import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, expect, it } from "vitest";
import { testDatabaseUrl } from "../database.js";
import { enqueueSuspensions } from "../../src/services/outbox.js";

const db = new PrismaClient({datasourceUrl:testDatabaseUrl(process.env)});
const issuer = `https://${randomUUID()}.invalid`;
const panels: number[] = [];
afterAll(async () => {
  await db.user.deleteMany({where:{issuer}});
  await db.backend.deleteMany({where:{id:{in:panels}}});
  await db.$disconnect();
});

async function fixture(enabled = false) {
  const revision = randomUUID(), profile = `p${randomUUID().slice(0, 8)}`;
  const panel = await db.backend.create({data:{kind:"3xui",name:`Retire ${profile}`,baseUrl:issuer,
    credentialsRef:`xui:${profile}`,enabled,capabilitiesJson:{profile,revision}}});
  panels.push(panel.id);
  const user = await db.user.create({data:{issuer,subject:randomUUID(),displayName:"Test"}});
  const ids = {userId:user.id,backendId:panel.id};
  const assignment = await db.backendUser.create({data:{...ids,externalResourceId:randomUUID(),
    confirmedStatus:"enabled"}});
  const device = await db.vpnDevice.create({data:{...ids,protocol:"CSQTT",title:"Phone",backendResourceId:randomUUID()}});
  return {panel,user,ids,assignment,device,revision};
}
const retire = async (id:number, revision:string, accept:boolean) => (await db.$queryRaw<{n:number}[]>`
  SELECT public.retire_xui_panel(${id}::integer, ${revision}::uuid, ${accept}::boolean) AS n`)[0]!.n;

it("refuses a live panel, a stale revision and a job in flight", async () => {
  const live = await fixture(true);
  expect(await retire(live.panel.id, live.revision, true)).toBe(-1);
  const busy = await fixture();
  expect(await retire(busy.panel.id, randomUUID(), true)).toBe(-1);
  await db.syncJob.create({data:{...busy.ids,action:"suspend",status:"RUNNING",startedAt:new Date(),
    idempotencyKey:randomUUID()}});
  expect(await retire(busy.panel.id, busy.revision, true)).toBe(-1);
});

it("changes nothing until unverified keys are accepted, then archives with history", async () => {
  const f = await fixture();
  const job = await db.syncJob.create({data:{...f.ids,action:"suspend",idempotencyKey:randomUUID()}});
  expect(await retire(f.panel.id, f.revision, false)).toBe(1);
  expect(await db.backend.findUnique({where:{id:f.panel.id}})).toMatchObject({retiredAt:null,name:f.panel.name});

  expect(await retire(f.panel.id, f.revision, true)).toBe(1);
  const archived = await db.backend.findUniqueOrThrow({where:{id:f.panel.id}});
  expect(archived.retiredAt).toBeInstanceOf(Date);
  expect(archived.credentialsRef).toBe(`xui-removed:${f.panel.id}`);
  expect(archived.name).not.toBe(f.panel.name);
  expect(await db.backendUser.findUnique({where:{id:f.assignment.id}})).toMatchObject({desiredStatus:"disabled"});
  expect(await db.vpnDevice.findUnique({where:{id:f.device.id}})).not.toBeNull();
  expect(await db.syncJob.findUnique({where:{id:job.id}})).toMatchObject({status:"SUPERSEDED"});
  expect(await retire(f.panel.id, f.revision, true)).toBe(-1);

  // No new intents for a panel that can never receive them.
  await db.$transaction(tx => enqueueSuspensions(tx, f.user.id));
  expect(await db.syncJob.count({where:f.ids})).toBe(1);
});

it("counts a device as revoked only with its own evidence", async () => {
  const f = await fixture();
  await db.backendUser.update({where:{id:f.assignment.id},data:{confirmedStatus:"disabled",desiredStatus:"disabled"}});
  expect(await retire(f.panel.id, f.revision, false)).toBe(1);
  await db.syncJob.create({data:{...f.ids,action:"suspend",status:"DONE",idempotencyKey:randomUUID(),
    payloadJson:{assignmentId:f.assignment.id,version:f.assignment.version,deviceId:f.device.id}}});
  expect(await retire(f.panel.id, f.revision, false)).toBe(0);
  expect((await db.backend.findUniqueOrThrow({where:{id:f.panel.id}})).retiredAt).toBeInstanceOf(Date);
});

it("counts a confirmed assignment whose only device was never issued", async () => {
  const f = await fixture();
  await db.vpnDevice.update({where:{id:f.device.id},data:{backendResourceId:null,desiredStatus:"requested"}});
  expect(await retire(f.panel.id, f.revision, false)).toBe(1);
});

it("waits for the owner before locking the panel, so revocation cannot deadlock it", async () => {
  const f = await fixture();
  let pending: Promise<number> | undefined;
  let finished = false;
  await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${f.user.id} FOR UPDATE`;
    pending = retire(f.panel.id, f.revision, true).finally(() => { finished = true; });
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(finished).toBe(false);
    await enqueueSuspensions(tx, f.user.id);
  });
  expect(await pending).toBe(1);
  expect(await db.syncJob.count({where:{...f.ids,status:"PENDING"}})).toBe(0);
});
