import type { PrismaClient, ExternalIdentity } from "@prisma/client";
import type { Directories } from "../providers/directory/registry.js";
import type { ClaimsView } from "../types.js";
import { findOrCreateUser } from "./identity.js";
import { expireDirectoryAccess, observeIdentity } from "./directory-status.js";

export async function enrollDirectories(db:PrismaClient, dirs:Directories) {
  if (dirs.clients.size) await db.externalIdentity.updateMany({
    where:{issuer:{in:[...dirs.clients.keys()]},directoryStatus:"UNMANAGED"},data:{directoryStatus:"UNKNOWN"},
  });
  await expireDirectoryAccess(db);
}

export async function check(db:PrismaClient, dirs:Directories, row:ExternalIdentity) {
  const client = dirs.clients.get(row.issuer);
  const directoryObjectId = row.directoryObjectId;
  if (!client || !directoryObjectId) return;
  const started = new Date();
  const result = await client.lookup(directoryObjectId);
  await observeIdentity(db,{...row,directoryObjectId},result,started,dirs.ttl);
  return result;
}

export async function directoryLogin(db:PrismaClient, claims:ClaimsView,
  opts:Parameters<typeof findOrCreateUser>[2], dirs?:Directories) {
  if (!dirs?.clients.has(claims.issuer)) return findOrCreateUser(db,claims,opts);
  const where = {issuer_subject:{issuer:claims.issuer,subject:claims.subject}};
  const required = {...opts,requireDirectory:true};
  let row = await db.externalIdentity.findUnique({where});
  if (!row || row.directoryStatus === "UNMANAGED" || !row.directoryObjectId) {
    // Persist the binding under denial before the first network call.
    await findOrCreateUser(db,claims,{...required,login:false});
    row = await db.externalIdentity.findUniqueOrThrow({where});
  }
  await check(db,dirs,row);
  return findOrCreateUser(db,claims,required);
}

export async function pollDirectory(db:PrismaClient, dirs:Directories, issuer:string,
  stopped = () => false, warn = () => {}) {
  let after:string | undefined;
  while (!stopped()) {
    const page:ExternalIdentity[] = await db.externalIdentity.findMany({
      where:{issuer,detachedAt:null,directoryObjectId:{not:null},subject:after === undefined ? undefined : {gt:after}},
      orderBy:{subject:"asc"},take:100,
    });
    if (!page.length) return;
    for (const row of page) {
      if (stopped()) return;
      after = row.subject;
      const attempt = row.lastAttemptAt;
      const delay = attempt && row.checkedAt && +attempt === +row.checkedAt ? dirs.poll : dirs.retry;
      if (attempt && Date.now()-Number(attempt) < delay*1000) continue;
      try {
        if (await check(db,dirs,row) === "UNKNOWN") warn();
      } catch { warn(); }
    }
  }
}

// One independent sequential worker per issuer; network I/O never holds a DB lock.
export function startPolling(db:PrismaClient, dirs:Directories, warn:()=>void) {
  let stopped = false;
  const workers = [...dirs.clients.keys()].map(issuer => {
    let running:Promise<void> | undefined;
    const tick = () => {
      if (running || stopped) return;
      running = pollDirectory(db,dirs,issuer,() => stopped,warn).catch(warn).finally(() => { running = undefined; });
    };
    const timer = setInterval(tick,dirs.retry*1000).unref();
    tick();
    return () => { clearInterval(timer); return running; };
  });
  return async () => { stopped = true; await Promise.all(workers.map(stop => stop())); };
}
