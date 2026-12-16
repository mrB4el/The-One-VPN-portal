import { afterAll, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { testDatabaseUrl } from "../database.js";
import { loadConfig } from "../../src/config.js";
import { loadDirectories } from "../../src/providers/directory/registry.js";
import { directoryLogin, enrollDirectories, pollDirectory, startPolling } from "../../src/services/directory-poll.js";
import { findOrCreateUser } from "../../src/services/identity.js";
import { createSession } from "../../src/services/session.js";

const db = new PrismaClient({datasourceUrl:testDatabaseUrl(process.env)});
afterAll(() => db.$disconnect());
const issuer = "https://staff.example.test/application/o/portal/";
const cfg = loadConfig({DATABASE_URL:testDatabaseUrl(process.env),OIDC_ISSUER_URL:issuer,OIDC_CLIENT_ID:"portal",VPN_ALLOWED_GROUPS:" staff , vpn "});
const entry = {providerId:"default",kind:"authentik",secretRef:"DIRECTORY_SECRET_TEST"};
const env = {DIRECTORY_PROVIDERS:JSON.stringify([entry]),DIRECTORY_SECRET_TEST:"fixture"};
const opts = {allowedGroups:["staff"],roleMap:{},login:true};
const claims = {issuer,subject:"poll",externalId:"42",active:true,displayName:"Employee",groupsComplete:true,groups:["staff"]};
it("rejects unsafe configuration without disclosing secrets", () => {
  for (const bad of [[entry,entry],[{...entry,providerId:"missing"}],[{...entry,token:"fixture"}],
    [{...entry,kind:"graph",clientId:"11111111-1111-1111-1111-111111111111"}]]) {
    expect(() => loadDirectories(cfg,{...env,DIRECTORY_PROVIDERS:JSON.stringify(bad)})).toThrow(/^Invalid directory configuration$/);
  }
  expect(() => loadDirectories(cfg,{...env,DIRECTORY_TTL_SECONDS:"300"})).toThrow();
  expect(() => loadDirectories(cfg,{...env,DIRECTORY_SECRET_TEST:""})).toThrow();
});
it("enrolls legacy sessions before serving and never guesses a missing object ID", async () => {
  const transport = vi.fn(async () => Response.json({pk:42,is_active:true,groups_obj:[{name:"staff"}]}));
  const dirs = loadDirectories(cfg,env,transport);
  const old = {...claims,subject:"legacy-poll",externalId:undefined};
  const {userId} = await findOrCreateUser(db,old,opts);
  await createSession(db,userId,600);
  await enrollDirectories(db,dirs);
  expect(await db.session.count({where:{userId}})).toBe(0);
  expect((await directoryLogin(db,old,opts,dirs)).decision.allowed).toBe(false);
  expect(transport).not.toHaveBeenCalled();
});
it("denies unconfirmed enrollment, polls due IDs and revokes existing sessions",async () => {
  const transport = vi.fn(async () => new Response(null,{status:404}));
  const dirs = loadDirectories(cfg,env,transport);
  const login = () => directoryLogin(db,claims,opts,dirs);
  const {userId,decision} = await login();
  expect(decision.reason).toBe("PROFILE_DISABLED");
  transport.mockImplementation(async () => Response.json({pk:42,is_active:true,groups_obj:[{name:"staff"}]}));
  expect((await login()).decision.allowed).toBe(true);
  await createSession(db,userId,600);
  await pollDirectory(db,dirs,issuer);
  expect(transport).toHaveBeenCalledTimes(2);
  transport.mockImplementation(async () => Response.json({pk:42,is_active:false}));
  await db.externalIdentity.updateMany({where:{userId},data:{lastAttemptAt:new Date(0),checkedAt:new Date(0)}});
  await pollDirectory(db,dirs,issuer);
  expect(await db.session.count({where:{userId}})).toBe(0);
  expect((await db.user.findUniqueOrThrow({where:{id:userId}})).enabledByPolicy).toBe(false);
  transport.mockImplementation(async () => new Response(null,{status:503}));
  expect((await login()).decision.allowed).toBe(false);
});
it("keeps the original TTL on incomplete groups and revokes an active nonmember without login", async () => {
  const subject = "group-poll";
  const where = {issuer_subject:{issuer,subject}};
  const transport = vi.fn(async () => Response.json({pk:68,is_active:true,groups_obj:[{name:"staff"}]}));
  const dirs = loadDirectories(cfg,env,transport);
  const {userId,decision} = await directoryLogin(db,{...claims,subject,externalId:"68"},opts,dirs);
  expect(decision.allowed).toBe(true);
  await createSession(db,userId,600);
  const due = () => db.externalIdentity.update({where,data:{lastAttemptAt:new Date(0)}});
  const original = await due();
  transport.mockImplementation(async () => Response.json({pk:68,is_active:true}));
  const warn = vi.fn();
  await pollDirectory(db,dirs,issuer,undefined,warn);
  expect(warn).toHaveBeenCalledOnce();
  expect(await db.externalIdentity.findUniqueOrThrow({where})).toMatchObject({
    directoryStatus:"ACTIVE",checkedAt:original.checkedAt,validUntil:original.validUntil,
  });
  expect(await db.session.count({where:{userId}})).toBe(1);
  await due();
  transport.mockImplementation(async () => Response.json({pk:68,is_active:true,groups_obj:[]}));
  await pollDirectory(db,dirs,issuer);
  expect(await db.externalIdentity.findUniqueOrThrow({where})).toMatchObject({directoryStatus:"DISABLED",validUntil:null});
  expect(await db.session.count({where:{userId}})).toBe(0);
  expect((await db.user.findUniqueOrThrow({where:{id:userId}})).enabledByPolicy).toBe(false);
});
it("runs the initial worker and drains it before shutdown",async () => {
  const workIssuer = "https://worker.example.test";
  const {userId} = await findOrCreateUser(db,{...claims,issuer:workIssuer},opts);
  await createSession(db,userId,600);
  const lookup = vi.fn(async () => "DISABLED" as const);
  const dirs = loadDirectories(cfg,{});
  dirs.clients.set(workIssuer,{kind:"authentik",lookup});
  const warn = vi.fn();
  const stop = startPolling(db,dirs,warn);
  try {
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledWith("42"));
  } finally { await stop(); }
  expect(warn).not.toHaveBeenCalled();
  expect(await db.session.count({where:{userId}})).toBe(0);
});
it("Graph denial disables an Authentik profile without another sign-in",async () => {
  const tenant = "11111111-1111-1111-1111-111111111111";
  const graph = `https://login.microsoftonline.com/${tenant}/v2.0`;
  const id = "33333333-3333-3333-3333-333333333333";
  const primary = {...claims,subject:"linked-worker",externalId:"67"};
  const auth = loadDirectories(cfg,env,async () => Response.json({pk:67,is_active:true,groups_obj:[{name:"staff"}]}));
  const {userId} = await directoryLogin(db,primary,opts,auth);
  await createSession(db,userId,600);
  await db.externalIdentity.create({data:{issuer:graph,subject:"alternate",userId,directoryObjectId:id,
    directoryStatus:"ACTIVE",checkedAt:new Date(0),validUntil:new Date(Date.now()+60000)}});
  const dirs = loadDirectories({...cfg,oidcIssuerUrl:graph},{...env,DIRECTORY_PROVIDERS:JSON.stringify([
    {...entry,kind:"graph",clientId:"22222222-2222-2222-2222-222222222222"},
  ])},async url => String(url).includes("/oauth2/") ?
    Response.json({access_token:"fixture",token_type:"Bearer",expires_in:3600}) : Response.json({id,accountEnabled:false}));
  await pollDirectory(db,dirs,graph);
  expect(await db.session.count({where:{userId}})).toBe(0);
  expect((await directoryLogin(db,primary,opts,auth)).decision.reason).toBe("PROFILE_DISABLED");
});
