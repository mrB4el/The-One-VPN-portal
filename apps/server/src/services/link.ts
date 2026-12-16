import type { PrismaClient } from "@prisma/client";
import type { LinkContext } from "../auth/flow.js";
import { sessionHash } from "../auth/flow.js";
import { ApiError } from "../errors.js";
import type { ClaimsView } from "../types.js";
import type { Directories } from "../providers/directory/registry.js";
import { isWebEligible } from "./session.js";
import { directoryVeto } from "./directory-status.js";
import { check } from "./directory-poll.js";
import { recordAudit } from "./audit.js";

export function deny():never { throw new ApiError("FORBIDDEN","Identity operation not allowed",403); }
export function validateContext(ctx:LinkContext, sid:string, owner:number) {
  if (ctx.owner !== owner || ctx.sessionHash !== sessionHash(sid) ||
      !(ctx.started <= Date.now() && Date.now()-ctx.started < 300000)) deny();
}
export function fresh(ctx:LinkContext, c:ClaimsView) {
  if (!c.active || !c.externalId || !c.authTime || !Number.isSafeInteger(c.authTime) ||
      c.authTime < Math.floor(ctx.proofStart/1000)-5 || c.authTime*1000 > Date.now()+5000) deny();
}

// A secondary issuer proves identity only. Never copy its profile or privileges.
export async function alternateLogin(db:PrismaClient, dirs:Directories | undefined, c:ClaimsView,
  primary:string, revision:string) {
  const row = await db.externalIdentity.findUnique({where:{issuer_subject:{issuer:c.issuer,subject:c.subject}}});
  if (!dirs || !row || row.detachedAt || !c.active || !c.externalId || c.externalId !== row.directoryObjectId ||
      !dirs.clients.has(primary) || !dirs.clients.has(c.issuer)) deny();
  await check(db,dirs,row);
  const user = await db.user.findUniqueOrThrow({where:{id:row.userId},include:{identities:true}});
  if (user.issuer !== primary || user.policyRevision !== revision || !user.externalId ||
      !user.identities.some(r => !r.detachedAt && r.issuer === primary && r.subject === user.subject &&
        r.directoryObjectId === user.externalId)) deny();
  const allowed = isWebEligible(user) && !directoryVeto(user.identities);
  if (!allowed) await recordAudit(db,{actorType:"user",actorId:String(user.id),action:"auth.login.denied",
    success:false,metadata:{reason:"PROFILE_DISABLED",issuer:c.issuer}});
  return {userId:user.id,created:false,decision:{allowed,matchedGroup:null,reason:allowed ? null : "PROFILE_DISABLED"},
    alternate:{issuer:c.issuer,subject:c.subject,directoryObjectId:c.externalId}};
}

export async function changeLink(db:PrismaClient, dirs:Directories, ctx:LinkContext, sid:string,
  primary:string, revision:string) {
  const unlink = ctx.stage === "unlink";
  if ((!unlink && ctx.stage !== "confirm") || !ctx.subject || !ctx.objectId) deny();
  const issuer_subject = {issuer:ctx.issuer,subject:ctx.subject};
  const checkedAt = new Date();
  const client = dirs.clients.get(ctx.issuer);
  if (!client) deny();
  if (unlink) {
    const row = await db.externalIdentity.findUnique({where:{issuer_subject}});
    if (!row || row.userId !== ctx.owner || row.detachedAt || row.directoryObjectId !== ctx.objectId ||
        await check(db,dirs,row) !== "ACTIVE") deny();
  } else if (await client.lookup(ctx.objectId) !== "ACTIVE") deny();
  const validUntil = new Date(+checkedAt+dirs.ttl*1000);
  await db.$transaction(async tx => {
    const key = JSON.stringify([ctx.issuer,ctx.subject]);
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`;
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${ctx.owner} FOR UPDATE`;
    const user = await tx.user.findUniqueOrThrow({where:{id:ctx.owner},include:{identities:true}});
    validateContext(ctx,sid,user.id);
    const session = await tx.session.findUnique({where:{id:sid}});
    if (!session || session.userId !== user.id || +session.expiresAt <= Date.now() ||
        user.issuer !== primary || user.policyRevision !== revision || user.role !== "USER" ||
        !isWebEligible(user) || directoryVeto(user.identities) || +validUntil <= Date.now() ||
        !user.identities.some(r => r.issuer === primary && r.subject === user.subject && !r.detachedAt &&
          r.directoryStatus === "ACTIVE" && r.directoryObjectId && r.directoryObjectId === user.externalId)) deny();
    const old = await tx.externalIdentity.findUnique({where:{issuer_subject}});
    if (old && (old.userId !== user.id || old.directoryObjectId !== ctx.objectId)) deny();
    if (unlink) {
      if (!old || old.detachedAt || old.directoryStatus !== "ACTIVE") deny();
      await tx.externalIdentity.update({where:{issuer_subject},data:{detachedAt:new Date()}});
    } else {
      if ((old && !old.detachedAt) || user.identities.some(r=>r.issuer===ctx.issuer && r.subject!==ctx.subject) ||
          await tx.user.findUnique({where:{issuer_subject}})) deny();
      const data = {directoryStatus:"ACTIVE" as const,checkedAt,validUntil,lastAttemptAt:checkedAt,detachedAt:null};
      if (old) await tx.externalIdentity.update({where:{issuer_subject},data});
      else await tx.externalIdentity.create({data:{...issuer_subject,...data,userId:user.id,directoryObjectId:ctx.objectId}});
    }
    await tx.session.deleteMany({where:{userId:user.id}});
    await recordAudit(tx,{actorType:"user",actorId:String(user.id),targetType:"user",targetId:String(user.id),
      action:unlink ? "identity.unlink" : "identity.link",success:true,metadata:{provider:ctx.provider}});
  });
}
