import type { DirectoryStatus, ExternalIdentity, Prisma, PrismaClient } from "@prisma/client";
import { enqueueSuspensions } from "./outbox.js";
import { recordAudit } from "./audit.js";
import type { Membership } from "../providers/directory/client.js";

type Key = Pick<ExternalIdentity, "issuer" | "subject">;
type Snapshot = Pick<ExternalIdentity, "directoryStatus" | "validUntil" | "checkedAt"> & {detachedAt?: Date | null};
export const directoryFields = {detachedAt:true, directoryStatus:true, validUntil:true, checkedAt:true} as const;

export function directoryVeto(rows: Snapshot[], now = Date.now()) {
  rows = rows.filter(r => !r.detachedAt);
  // Existing standalone OIDC remains usable until directory monitoring begins.
  if (rows.length === 1 && rows[0]?.directoryStatus === "UNMANAGED") return null;
  if (rows.some(r => r.directoryStatus === "DISABLED" || r.directoryStatus === "DELETED")) {
    return "DIRECTORY_INACTIVE";
  }
  if (!rows.length || rows.some(r => r.directoryStatus !== "ACTIVE" || !r.checkedAt ||
      !r.validUntil || r.validUntil.getTime() <= now)) return "DIRECTORY_STALE";
  return null;
}

// Caller holds the owner lock. Positive results never grant access or resume VPN.
async function enforce(tx: Prisma.TransactionClient, userId: number, previous?: Snapshot, lostGroup = false) {
  const user = await tx.user.findUniqueOrThrow({where:{id:userId},include:{identities:{select:directoryFields}}});
  // Include the locked pre-renewal evidence until the transition commits.
  const reason = directoryVeto(user.identities) ??
    (previous?.directoryStatus === "ACTIVE" ? directoryVeto([previous]) : null) ??
    (lostGroup ? "DIRECTORY_GROUP_LOST" : null);
  if (!reason) return;
  await tx.session.deleteMany({where:{userId}});
  const status = user.adminBlocked ? "BLOCKED" : user.status === "REVOKE_PENDING" ? "REVOKE_PENDING" : "DISABLED";
  const disabledReason = user.adminBlocked ? "admin.block" : reason;
  await tx.user.update({where:{id:userId},data:{enabledByPolicy:false,status,disabledReason,role:"USER",adminBaseRole:null}});
  const {jobsEnqueued} = await enqueueSuspensions(tx,userId);
  if (user.enabledByPolicy || jobsEnqueued || user.disabledReason !== disabledReason) {
    await recordAudit(tx,{actorType:"system",action:"directory.denied",targetType:"user",
      targetId:String(userId),success:true,metadata:{reason,jobsEnqueued}});
  }
}

/** Drops stored watched groups the directory no longer reports; never adds one. */
async function removeLostGroups(tx: Prisma.TransactionClient, userId: number, key: Key, membership: Membership) {
  // Stored groups are policy input only for the owner's primary identity.
  if (!await tx.user.findFirst({where:{id:userId,issuer:key.issuer,subject:key.subject},select:{id:true}})) return false;
  const absent = membership.watched.filter(name => !membership.groups.includes(name));
  const {count} = await tx.userGroup.deleteMany({where:{userId,group:{providerId:key.issuer,name:{in:absent}}}});
  return count > 0;
}

/** Internal trusted adapter boundary. Timestamp is the poll start, not its completion. */
export async function observeIdentity(db: PrismaClient, key: Key & {directoryObjectId?:string; userId?:number},
  status: Exclude<DirectoryStatus,"UNMANAGED">, started: Date, ttlSeconds: number, membership?: Membership) {
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 86400 ||
      !Number.isFinite(+started) || +started > Date.now()+1000) throw new Error("Invalid directory observation");
  const where = {issuer_subject:{issuer:key.issuer,subject:key.subject}};
  return db.$transaction(async tx => {
    const owner = await tx.externalIdentity.findUniqueOrThrow({where,select:{userId:true}});
    const {userId} = owner;
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
    const row = await tx.externalIdentity.findUniqueOrThrow({where});
    if (row.detachedAt) return false;
    if (row.userId !== userId) throw new Error("Identity owner changed");
    if ((key.directoryObjectId !== undefined && key.directoryObjectId !== row.directoryObjectId) ||
        (key.userId !== undefined && key.userId !== userId)) return false;
    // A failed attempt must not hide an earlier in-flight confirmed denial.
    const error = status === "UNKNOWN";
    const watermark = error ? row.lastAttemptAt : row.checkedAt;
    const veto = status === "DISABLED" || status === "DELETED";
    if (watermark && (+started < +watermark || (+started === +watermark &&
        !(veto && row.directoryStatus === "ACTIVE")))) return false;
    const directoryStatus = error && row.directoryStatus !== "UNMANAGED" ? row.directoryStatus : status;
    await tx.externalIdentity.update({where,data:{
      directoryStatus, lastAttemptAt: new Date(Math.max(+(row.lastAttemptAt ?? started),+started)),
      ...(!error && {checkedAt:started,validUntil:status === "ACTIVE" ? new Date(+started+ttlSeconds*1000) : null}),
    }});
    if (row.directoryStatus !== directoryStatus || error) {
      await recordAudit(tx,{actorType:"system",action:"directory.observed",targetType:"user",targetId:String(userId),
        success:!error,metadata:{issuer:key.issuer,status,previous:row.directoryStatus}});
    }
    const lostGroup = status === "ACTIVE" && !!membership && await removeLostGroups(tx,userId,key,membership);
    await enforce(tx,userId,row,lostGroup);
    return true;
  });
}

/** Only local expiration; never substitutes a successful remote check. */
export async function expireDirectoryAccess(db: PrismaClient) {
  let after = 0;
  for (;;) {
    const page = await db.user.findMany({where:{id:{gt:after},enabledByPolicy:true},
      select:{id:true,identities:{select:directoryFields}},take:100,orderBy:{id:"asc"}});
    if (!page.length) return;
    for (const {id,identities} of page) {
      after = id;
      if (!directoryVeto(identities)) continue;
      await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${id} FOR UPDATE`;
        await enforce(tx,id);
      });
    }
  }
}
