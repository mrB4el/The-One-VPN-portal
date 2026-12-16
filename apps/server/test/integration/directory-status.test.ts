import { afterAll, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { testDatabaseUrl } from "../database.js";
import { findOrCreateUser } from "../../src/services/identity.js";
import { createSession, getSession } from "../../src/services/session.js";
import { observeIdentity, expireDirectoryAccess } from "../../src/services/directory-status.js";

const db = new PrismaClient({datasourceUrl:testDatabaseUrl(process.env)});
afterAll(() => db.$disconnect());
import { loadConfig } from "../../src/config.js";
import { policyRevision, policyRevisions } from "../../src/services/policy.js";
import { refreshPolicies } from "../../src/services/policy-refresh.js";
const opts = {allowedGroups:["staff"], roleMap:{}};
async function linked(subject:string) {
  const p = await profile(subject);
  const {userId} = p;
  const cfg = loadConfig({DATABASE_URL:testDatabaseUrl(process.env),OIDC_ISSUER_URL:p.primary.issuer,
    OIDC_CLIENT_ID:"main",VPN_ALLOWED_GROUPS:"staff",OIDC_EXTRA_PROVIDERS:JSON.stringify([
      {id:"office",issuer:p.other.issuer,clientId:"office",linkOnly:true,allowedGroups:"staff",roleMap:""}])});
  for (const id of [p.primary,p.other]) {
    await db.externalIdentity.update({where:{issuer_subject:id},data:{directoryObjectId:subject}});
    await observeIdentity(db,id,"ACTIVE",new Date(),900);
  }
  // Mirror the binding onto the user before re-login, otherwise the
  // identity guard in findOrCreateUser rejects the mismatched mapping.
  await db.user.update({where:{id:userId},data:{externalId:subject}});
  await p.login();
  const revision = policyRevision(cfg);
  await db.user.update({where:{id:userId},data:{policyRevision:revision,lastSeenAt:new Date(),externalId:subject}});
  const issue = () => createSession(db,userId,600,{revision,created:false,matchedGroup:null,
    sourceRevision:policyRevision(cfg.extraProviders[0]!),alternate:{...p.other,directoryObjectId:subject}});
  return {...p,cfg,issue,revision};
}

it.each(["rotate","remove"])("%s secondary invalidates only sessions from that registration",async mode => {
  const {cfg,issue,userId} = await linked(mode);
  const primary = await createSession(db,userId,600);
  const first = await issue(), second = await issue();
  expect(await getSession(db,first.id,policyRevisions(cfg))).not.toBeNull();
  const next = {...cfg,extraProviders:mode === "remove" ? [] : cfg.extraProviders.map(p=>({...p,oidcClientId:"new"}))};
  expect.soft(await getSession(db,first.id,policyRevisions(next)) === null).toBe(true);
  await refreshPolicies(db,next);
  expect(await db.session.count({where:{id:second.id}})).toBe(0);
  expect(await getSession(db,primary.id,policyRevisions(next))).not.toBeNull();
});
async function profile(subject:string) {
  const primary = {issuer:"https://auth.test",subject};
  const other = {issuer:"https://entra.test",subject};
  const claims = {...primary, active:true, displayName:"Employee",groupsComplete:true,groups:["staff"]};
  const login = () => findOrCreateUser(db,claims,opts);
  const {userId} = await login();
  const backend = await db.backend.create({data:{kind:"test",name:subject,baseUrl:"https://example.invalid",credentialsRef:"ref"}});
  await db.backendUser.create({data:{userId,backendId:backend.id}});
  await db.externalIdentity.create({data:{...other,userId}});
  const user = () => db.user.findUniqueOrThrow({where:{id:userId}});
  return {primary,other,userId,user,login};
}

it("revokes unread sessions when ACTIVE arrives after expiry before sweep", async () => {
  const p = await profile("late-renewal");
  const {userId} = p;
  for (const id of [p.primary,p.other]) await observeIdentity(db,id,"ACTIVE",new Date(Date.now()-10000),900);
  await p.login();
  await createSession(db,userId,600);
  const where = {targetId:String(userId),action:"directory.denied"};
  const before = await db.auditEvent.count({where});
  await db.externalIdentity.update({where:{issuer_subject:p.other},data:{validUntil:new Date(0)}});
  await observeIdentity(db,p.other,"ACTIVE",new Date(),900);
  expect(await db.session.count({where:{userId}})).toBe(0);
  expect(await p.user()).toMatchObject({enabledByPolicy:false,status:"DISABLED"});
  expect(await db.auditEvent.count({where})).toBe(before+1);
  expect(await db.syncJob.count({where:{userId,action:"suspend"}})).toBe(1);
  expect((await p.login()).decision.allowed).toBe(true);
});

it.each(["primary","other"] as const)("%s veto survives login, replay and directory failure",async key => {
  const p = await profile("veto-"+key);
  const {userId} = p;
  const now = new Date();
  for (const id of [p.primary,p.other]) await observeIdentity(db,id,"ACTIVE",now,900);
  expect((await p.login()).decision.allowed).toBe(true);
  await createSession(db,userId,600);
  await createSession(db,userId,600);
  const denied = new Date(now.getTime()+1);
  await observeIdentity(db,p[key],"DISABLED",denied,900);
  expect(await db.session.count({where:{userId}})).toBe(0);
  await observeIdentity(db,p[key],"ACTIVE",now,900);
  await observeIdentity(db,p[key],"ACTIVE",denied,900);
  await observeIdentity(db,p[key],"UNKNOWN",new Date(+denied+1),900);
  expect((await p.login()).decision.allowed).toBe(false);
  expect(await p.user()).toMatchObject({status:"DISABLED",enabledByPolicy:false});
  await expect(createSession(db,userId,600)).rejects.toMatchObject({httpStatus:403});
  expect(await db.syncJob.count({where:{userId,action:"suspend"}})).toBe(1);
  await observeIdentity(db,p[key],"ACTIVE",new Date(+denied+2),900);
  expect((await p.user()).enabledByPolicy).toBe(false);
  expect((await p.login()).decision.allowed).toBe(true);
  expect(await db.session.count({where:{userId}})).toBe(0);
});

it("requires all linked observations, rejects expiry and sweeps without login",async () => {
  const p = await profile("linked-expiry");
  const now = new Date();
  await observeIdentity(db,p.primary,"ACTIVE",now,900);
  expect((await p.login()).decision.allowed).toBe(false);
  await observeIdentity(db,p.other,"ACTIVE",now,900);
  expect((await p.login()).decision.allowed).toBe(true);
  const session = await createSession(db,p.userId,600);
  await observeIdentity(db,p.other,"UNKNOWN",new Date(+now+1),900);
  expect(await getSession(db,session.id)).not.toBeNull();
  await db.externalIdentity.update({where:{issuer_subject:p.other},data:{validUntil:new Date(0)}});
  await expect(createSession(db,p.userId,600)).rejects.toMatchObject({httpStatus:403});
  expect(await getSession(db,session.id)).toBeNull();
  await expireDirectoryAccess(db);
  expect(await p.user()).toMatchObject({enabledByPolicy:false,disabledReason:"DIRECTORY_STALE"});
});

it("never lifts an admin block or a confirmed deletion on another login",async () => {
  const p = await profile("linked-deleted");
  const now = new Date();
  await observeIdentity(db,p.other,"DELETED",now,900);
  await observeIdentity(db,p.primary,"ACTIVE",now,900);
  expect((await p.login()).decision.allowed).toBe(false);
  await db.user.update({where:{id:p.userId},data:{adminBlocked:true,status:"BLOCKED"}});
  await observeIdentity(db,p.other,"ACTIVE",new Date(+now+1),900);
  expect((await p.login()).decision.allowed).toBe(false);
  expect((await p.user()).status).toBe("BLOCKED");
});
