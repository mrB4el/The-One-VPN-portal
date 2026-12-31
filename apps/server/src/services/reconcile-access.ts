import type { Prisma, PrismaClient } from "@prisma/client";
import { enqueueSuspensions } from "./outbox.js";
import { recordAudit } from "./audit.js";

// Only explicit denials. Missing positive evidence during onboarding is not a revocation.
const denied: Prisma.UserWhereInput = {
  OR: [{adminBlocked:true}, {enabledByPolicy:false,status:{in:["BLOCKED","DISABLED","REVOKE_PENDING"]}}],
  backendUsers:{some:{}},
};
const pageSize = 16;

/** Repair local intent only; only the panel worker can confirm remote state. */
export async function reconcileDeniedAccess(db: PrismaClient, after = 0) {
  const page = await db.user.findMany({where:{...denied,id:{gt:after}},
    select:{id:true},orderBy:{id:"asc"},take:pageSize});
  let jobsEnqueued = 0, failed = 0;
  for (const {id} of page) {
    after = id;
    try {
      jobsEnqueued += await repairOwner(db,id);
    } catch {
      // Retry this owner on the next sweep without blocking the rest of the page.
      failed++;
    }
  }
  return {after:page.length === pageSize ? after : 0,jobsEnqueued,failed};
}

function repairOwner(db: PrismaClient, id: number) {
  return db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${id} FOR UPDATE`;
      if (!await tx.user.findFirst({where:{...denied,id},select:{id:true}})) return 0;
      const changed = await tx.backendUser.count({where:{userId:id,desiredStatus:{not:"disabled"}}});
      const result = await enqueueSuspensions(tx,id);
      if (changed || result.jobsEnqueued) {
        await recordAudit(tx,{actorType:"system",action:"access.reconciled",targetType:"user",
          targetId:String(id),success:true,metadata:{assignmentsDisabled:changed,jobsEnqueued:result.jobsEnqueued}});
      }
      return result.jobsEnqueued;
  });
}
