import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AppDeps } from "../app.js";
import { cookieSecure, providers, type ProviderConfig } from "../config.js";
import { callbackPath, consumeFlow, sessionHash, storeFlow, type CallbackFlow, type LinkContext, type OidcService } from "../auth/flow.js";
import { makeCsrfGuard, makeSessionGuard } from "../plugins/session-guard.js";
import { policyRevision, policyRevisions } from "../services/policy.js";
import { changeLink, deny, fresh, validateContext } from "../services/link.js";
import { recordAudit } from "../services/audit.js";
import { preferences } from "../services/provider-preferences.js";
import { directoryLogin } from "../services/directory-poll.js";
import { parseCsvList, parseRoleMap } from "../config.js";
import type { ClaimsView } from "../types.js";

export function linkRoutes(app:FastifyInstance, deps:AppDeps, service:(id:string)=>OidcService) {
  const {db,config,directories:dirs} = deps;
  const entries = providers(config);
  const main = entries[0]!;
  const revision = policyRevision(main);
  const spa = config.postLoginRedirect.split('#')[0];
  const monitored = (p:ProviderConfig) => dirs?.clients.has(main.oidcIssuerUrl) && dirs.clients.has(p.oidcIssuerUrl);
  const guard = makeSessionGuard(db,config.cookieName,policyRevisions(config));
  const opts = {path:"/",httpOnly:true,secure:cookieSecure(config),sameSite:"lax" as const,maxAge:300};
  function target(id:unknown) {
    const p = entries.find(e => e.id === id && e.linkOnly);
    if (!p || !dirs?.clients.has(main.oidcIssuerUrl) || !dirs.clients.has(p.oidcIssuerUrl)) deny();
    return p;
  }
  app.get('/api/providers', async () => {
    const visible = entries.filter(p => !p.linkOnly || monitored(p));
    const rows = await preferences(db, visible);
    return { providers: rows.filter(p => !p.paused).map(({id,label}) => ({id, name: label || id})) };
  });
  app.get('/api/me/identities',{preHandler:guard},async req => {
    const user = await db.user.findUniqueOrThrow({where:{id:req.user!.id},select:{
      externalId:true,issuer:true,role:true,identities:{where:{detachedAt:null},select:{issuer:true}},
    }});
    if (user.issuer!==main.oidcIssuerUrl || user.role!=='USER' || !user.externalId) return {identities:[]};
    return {identities:entries.filter(p=>p.linkOnly && monitored(p)).map(p=>({
      id:p.id,name:p.id,linked:user.identities.some(r=>r.issuer===p.oidcIssuerUrl),
    }))};
  });
  // Preview is read-only. Only the CSRF-protected confirmation consumes the flow.
  app.get('/api/me/identities/preview',{preHandler:guard},async (req,reply)=>{
    reply.header('cache-control','no-store');
    const handle=req.cookies.portal_confirm;
    if (!handle || !/^[A-Za-z0-9_-]{43}$/.test(handle) || req.user!.role!=='USER') deny();
    const confirmation=sessionHash(handle);
    const row=await db.authFlow.findUnique({where:{id:confirmation}});
    const ctx=row?.linkContext as unknown as LinkContext | null;
    if(!row || row.expiresAt.getTime()<=Date.now() || !ctx?.browser || ctx.stage!=='confirm') deny();
    validateContext(ctx,req.sessionId!,req.user!.id);
    const p=target(ctx.provider);
    if(row.issuer!==p.oidcIssuerUrl || ctx.issuer!==row.issuer || row.clientId!==p.oidcClientId ||
        ctx.client!==row.clientId || row.redirectUri!==new URL(callbackPath(p.id),config.publicUrl).href) deny();
    return {provider:p.id,confirmation,suggested:ctx.suggested,displayName:ctx.name,email:ctx.email};
  });
  async function begin(reply:FastifyReply,p:ProviderConfig,link:LinkContext) {
    const {flow,authorizationUrl} = await service(p.id).beginLogin(true);
    reply.cookie("portal_flow",await storeFlow(db,p,{...flow,link}),opts);
    return link.stage === "target" ? reply.redirect(authorizationUrl,303) : reply.send({authorizationUrl});
  }
  async function audit(req:FastifyRequest,action:string,success:boolean) {
    await recordAudit(db,{actorType:"user",actorId:String(req.user!.id),targetType:"user",
      targetId:String(req.user!.id),action:`identity.${action}`,success});
  }
  async function commit(req:FastifyRequest,reply:FastifyReply,ctx:LinkContext) {
    if (!dirs) deny();
    await changeLink(db,dirs,ctx,req.sessionId!,main.oidcIssuerUrl,revision);
    reply.clearCookie(config.cookieName,{path:"/",secure:opts.secure});
    if(ctx.browser && ctx.stage==='unlink') return reply.redirect(`${spa}#/login`,303);
    return reply.code(204).send();
  }
  for (const action of ["link","unlink","confirm"] as const) {
    app.post(`/api/me/identities/${action}`,{preHandler:[guard,makeCsrfGuard()],
      config:{rateLimit:{max:config.rateLimitStrictMax}}},async (req,reply) => {
      reply.header("cache-control","no-store");
      try {
        const p = target((req.body as {provider?:unknown} | null)?.provider);
        const owner = req.user!.id;
        if (action === "confirm") {
          reply.clearCookie("portal_confirm",{path:"/",secure:opts.secure});
          const handle = req.cookies.portal_confirm;
          const ctx = (await consumeFlow(db,p,handle))?.link;
          if (!handle || (req.body as {confirmation?:unknown}).confirmation !== sessionHash(handle)) deny();
          if (!ctx || ctx.stage !== "confirm" || ctx.provider !== p.id || ctx.issuer !== p.oidcIssuerUrl || ctx.client !== p.oidcClientId) deny();
          validateContext(ctx,req.sessionId!,owner);
          return await commit(req,reply,ctx);
        }
        const user = await db.user.findUniqueOrThrow({where:{id:owner},include:{identities:true}});
        const current = user.identities.find(r=>r.issuer===p.oidcIssuerUrl && !r.detachedAt);
        if (user.issuer !== main.oidcIssuerUrl || user.role !== "USER" || !user.externalId ||
            (action === "unlink") !== !!current) deny();
        const started = Date.now();
        await audit(req,action+".started",true);
        return await begin(reply,main,{stage:action === "link" ? "owner" : "unlink",owner,
          browser:(req.body as {browser?:unknown}).browser===true,
          provider:p.id,issuer:p.oidcIssuerUrl,client:p.oidcClientId,sessionHash:sessionHash(req.sessionId!),
          started,proofStart:started,subject:current?.subject,objectId:current?.directoryObjectId ?? undefined});
      } catch (e) { await audit(req,action,false); throw e; }
    });
  }
  return async (req:FastifyRequest,reply:FastifyReply,flow:CallbackFlow,c:ClaimsView) => {
    await guard(req,reply);
    reply.header("cache-control","no-store");
    const ctx = flow.link!;
    try {
      validateContext(ctx,req.sessionId!,req.user!.id);
      fresh(ctx,c);
      const p = target(ctx.provider);
      if (p.oidcIssuerUrl !== ctx.issuer || p.oidcClientId !== ctx.client || !dirs) deny();
      if (ctx.stage === "owner" || ctx.stage === "unlink") {
        const user = await db.user.findUniqueOrThrow({where:{id:ctx.owner}});
        if (c.issuer !== main.oidcIssuerUrl || user.issuer !== c.issuer || user.subject !== c.subject ||
            user.externalId !== c.externalId) deny();
        const outcome = await directoryLogin(db,c,{revision,login:true,allowedGroups:parseCsvList(main.vpnAllowedGroups),
          roleMap:parseRoleMap(main.groupRoleMap)},dirs);
        if (!outcome.decision.allowed || outcome.role !== "USER" || outcome.userId !== ctx.owner) deny();
        if (ctx.stage === "unlink") return await commit(req,reply,ctx);
        return await begin(reply,p,{...ctx,stage:"target",proofStart:Date.now(),
          email:c.emailVerified ? c.email : undefined,name:c.name});
      }
      if (ctx.stage !== "target" || c.issuer !== p.oidcIssuerUrl) deny();
      const norm = (v:string) => v.trim().normalize("NFC").toLowerCase();
      const suggested = !!(ctx.email && c.emailVerified && c.email && ctx.name && norm(ctx.name) &&
        norm(ctx.email) && norm(ctx.email) === norm(c.email) && typeof c.name === "string" &&
        norm(ctx.name) === norm(c.name));
      const link:LinkContext = {...ctx,stage:"confirm",subject:c.subject,objectId:c.externalId,
        suggested, email:ctx.browser && c.emailVerified ? c.email : undefined,
        name:ctx.browser && c.name!==c.subject ? c.name : undefined};
      const handle = await storeFlow(db,p,{...flow,link});
      reply.cookie("portal_confirm",handle,opts);
      if(ctx.browser) return reply.redirect(`${spa}#/confirm`,303);
      return reply.send({provider:p.id,confirmation:sessionHash(handle),suggested,
        displayName:c.name === undefined || c.name === c.subject ? undefined : c.name,email:c.emailVerified ? c.email : undefined});
    } catch (e) { await audit(req,ctx.stage === "unlink" ? "unlink" : "link",false); throw e; }
  };
}
