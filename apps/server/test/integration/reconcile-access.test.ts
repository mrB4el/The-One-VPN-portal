import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "../database.js";
import { reconcileDeniedAccess } from "../../src/services/reconcile-access.js";

it("reports failed owners without starving subsequent pages", async () => {
  const transaction = vi.fn().mockRejectedValueOnce(new Error("untrusted message")).mockResolvedValue(0);
  const page = Array.from({length:16},(_,i)=>({id:i+21}));
  const client = {user:{findMany:async()=>page},$transaction:transaction} as unknown as PrismaClient;
  expect(await reconcileDeniedAccess(client,20)).toEqual({after:36,jobsEnqueued:0,failed:1});
  expect(transaction).toHaveBeenCalledTimes(page.length);
});

const db = new PrismaClient({datasourceUrl:testDatabaseUrl(process.env)});
const issuer = `https://${randomUUID()}.invalid`;
const name = randomUUID();
afterAll(async () => {
  await db.user.deleteMany({where:{issuer}});
  await db.backend.deleteMany({where:{name}});
  await db.$disconnect();
});

it("repairs lost per-device suspensions once, preserving failed jobs, reserved slots and allowed owners", async () => {
  const backend = await db.backend.create({data:{kind:"3xui",name,baseUrl:issuer,credentialsRef:"fixture"}});
  const create = async (blocked:boolean) => {
    const user = await db.user.create({data:{issuer,subject:randomUUID(),displayName:"Test",
      adminBlocked:blocked,status:blocked ? "BLOCKED" : "ACTIVE",enabledByPolicy:!blocked}});
    const ids = {userId:user.id,backendId:backend.id};
    const assignment = await db.backendUser.create({data:{...ids,externalResourceId:randomUUID(),desiredStatus:"enabled"}});
    for (const policy of ["issued","second","reserved"]) {
      await db.vpnDevice.create({data:{...ids,protocol:"CSQTT",policy,title:policy,
        backendResourceId:policy === "reserved" ? null : randomUUID()}});
    }
    return {user,assignment,ids};
  };
  const allowed = await create(false);
  const denied = await create(true);
  const run = () => reconcileDeniedAccess(db,allowed.user.id-1);
  const jobs = () => db.syncJob.findMany({where:denied.ids,orderBy:{id:"asc"}});
  await Promise.all([run(),run()]);
  const initial = await jobs();
  expect(initial).toHaveLength(2);
  expect(initial.every(j=>j.action === "suspend")).toBe(true);
  expect(await db.syncJob.count({where:allowed.ids})).toBe(0);
  expect(await db.backendUser.findUnique({where:{id:allowed.assignment.id}})).toMatchObject({desiredStatus:"enabled"});
  await db.syncJob.update({where:{id:initial[0]!.id},data:{status:"FAILED",attempts:5}});
  await db.syncJob.delete({where:{id:initial[1]!.id}});
  await run();
  await run();
  expect(await jobs()).toMatchObject([{status:"FAILED",attempts:5},{status:"PENDING",idempotencyKey:initial[1]!.idempotencyKey}]);
  expect(await db.auditEvent.count({where:{action:"access.reconciled",targetId:String(denied.user.id)}})).toBe(2);
});
