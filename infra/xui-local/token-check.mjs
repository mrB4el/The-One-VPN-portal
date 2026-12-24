// Executed inside the disposable portal image by smoke-token.py only.
import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { PrismaClient } from '@prisma/client';
import pino from 'pino';
import { buildApp } from './dist/app.js';
import { runtimeConfig, setupAdmin } from './dist/services/setup.js';
import { watchManaged } from './dist/workers/managed-xui.js';
import { XuiClient } from './dist/providers/panels/xui.js';

const base = 'https://127.0.0.1:2053';
const origin = 'https://portal.invalid';
const lines = createInterface({input:process.stdin});
const input = lines[Symbol.asyncIterator]();
const db = new PrismaClient();
const workerDb = new PrismaClient();
const workerDb2 = new PrismaClient();
const stop = new AbortController();
let app, watching, watching2, stage = 'database guard';
const check = ok => { if (!ok) throw Error(); };
const key = () => randomBytes(32).toString('hex');
const timeout = setTimeout(() => process.exit(1), 45000);
try {
  check(process.env.DATABASE_URL === 'postgresql://postgres@127.0.0.1:5432/rotation');
  stage = 'initial status';
  const first = JSON.parse((await input.next()).value);
  const status = await fetch(base+'/panel/api/server/status',{headers:{authorization:'Bearer '+first},redirect:'error'});
  check(status.ok);
  const {panelGuid:guid, panelVersion} = (await status.json()).obj;
  check(guid && panelVersion === process.argv[1]);
  stage = 'startup';
  const env = {DATABASE_URL:process.env.DATABASE_URL, PUBLIC_URL:origin, SUBSCRIPTION_KEY_HEX:key(),
    XUI_PRIMARY_KEY:key(), XUI_PROFILES:JSON.stringify([{id:'primary',guid,base,subBase:'https://sub.invalid/links/',managedToken:true}])};
  const config = await runtimeConfig(db,env);
  const worker = await runtimeConfig(workerDb,env);
  const worker2 = await runtimeConfig(workerDb2,env);
  check(worker.xuiProfiles.length === 0);
  const password = key();
  await setupAdmin(db,password);
  app = await buildApp({config,db,logger:pino({level:'silent'})});
  watching = watchManaged(workerDb,worker,stop.signal,()=>{});
  watching.catch(()=>stop.abort());
  watching2 = watchManaged(workerDb2,worker2,stop.signal,()=>{});
  watching2.catch(()=>stop.abort());
  stage = 'local login';
  const login = await app.inject({method:'POST',url:'/auth/local',headers:{origin},payload:{username:'admin',password}});
  check(login.statusCode === 200);
  const cookie = login.headers['set-cookie'].split(';')[0];
  const me = await app.inject({url:'/api/me',headers:{cookie}});
  const headers = {cookie,'x-csrf-token':me.json().csrfToken};
  const post = (path,payload) => app.inject({method:'POST',url:'/api/admin/xui/'+path,headers,payload});
  const profile = 'primary';
  const save = (token,revision) => post('token',{profile,token,revision});
  async function pickup(expected) {
    for (const w of [worker, worker2]) {
      for (let i=0;i<80 && w.xuiProfiles[0]?.token !== expected;i++) await delay(100);
      check(!stop.signal.aborted && w.xuiProfiles[0]?.token === expected);
      const p = w.xuiProfiles[0];
      await new XuiClient(p.base,p.token).listInbounds(p.guid);
    }
  }
  stage = 'first save';
  const initial = await save(first,null);
  check(initial.statusCode === 200);
  const {revision} = initial.json();
  stage = 'initial worker pickup';
  await pickup(first);
  stage = 'invalid replacement';
  check((await save(key(),revision)).json().error.message === 'XUI_AUTH');
  check((await post('probe',{profile})).statusCode === 200);
  console.log('activated');
  const second = JSON.parse((await input.next()).value);
  stage = 'old token denied';
  check((await post('probe',{profile})).json().error.message === 'XUI_AUTH');
  stage = 'second save';
  const rotated = await save(second,revision);
  check(rotated.statusCode === 200 && rotated.json().revision !== revision);
  check((await post('probe',{profile})).statusCode === 200);
  console.log('rotated');
  stage = 'worker reload';
  await pickup(second);
  stage = 'audit and persistence';
  const audit = await db.auditEvent.findMany({where:{action:'xui.token'}});
  const rows = await db.xuiToken.findMany();
  check(rows.length === 1 && audit.length === 2);
  const catalog = await app.inject({url:'/api/admin/xui',headers});
  check(catalog.json().targets[0].revision === rotated.json().revision);
  const output = JSON.stringify([rows,audit,catalog.body,initial.body,rotated.body]);
  check(!output.includes(first) && !output.includes(second));
  check((await runtimeConfig(db,env)).xuiProfiles[0].token === second);
  stage = 'invalid stored credential';
  const where = {id:profile};
  await db.xuiToken.update({where,data:{secret:'invalid'}});
  const broken = await app.inject({url:'/api/admin/xui',headers});
  check(broken.statusCode === 200 && broken.json().targets[0].unavailable === true && config.xuiProfiles.length === 0);
  for (let i=0;i<80 && worker.xuiProfiles.length;i++) await delay(100);
  for (let i=0;i<80 && worker2.xuiProfiles.length;i++) await delay(100);
  stage = 'worker survives refresh failure';
  check(!stop.signal.aborted && worker.xuiProfiles.length === 0 && worker2.xuiProfiles.length === 0);
  await db.xuiToken.update({where,data:{secret:rows[0].secret}});
  stage = 'recovery without restart';
  await pickup(second);
  check((await app.inject({url:'/api/admin/xui',headers})).statusCode === 200);
  check((await post('probe',{profile})).statusCode === 200);
  console.log('verified');
} catch {
  console.log('FAIL '+stage);
  process.exitCode = 1;
} finally {
  stop.abort();
  lines.close();
  await Promise.all([watching, watching2]);
  await app?.close();
  await Promise.all([db.$disconnect(),workerDb.$disconnect(),workerDb2.$disconnect()]);
  clearTimeout(timeout);
  process.stdin.unref?.();
}
