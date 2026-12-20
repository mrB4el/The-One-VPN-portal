import { Prisma } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { ApiError } from '../errors.js';
import { makeCsrfGuard,makeRoleGuard,type makeSessionGuard } from '../plugins/session-guard.js';
import { recordAudit } from '../services/audit.js';

// Only these public fields are ever read from the database, including after upgrades.
const name=z.string().trim().max(64).regex(/^[^<>\x00-\x1f]*$/);
const note=z.string().trim().max(600).regex(/^[^<>\x00-\x09\x0b\x0c\x0e-\x1f]*$/);
const link=z.string().max(512).refine(raw=>{
 if(raw==='')return true;
 const url=URL.parse(raw);
 return raw.startsWith('https://') && url?.protocol==='https:' && !url.username && !url.password && !/[\s\\]/.test(raw);
});
function luminance(value:string){
 const [r,g,b]=[1,3,5].map(i=>parseInt(value.slice(i,i+2),16)/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4);
 return 0.2126*r!+0.7152*g!+0.0722*b!+0.05;
}
const hex=z.string().regex(/^#[a-f0-9]{6}$/i);
// Only fixed-size raw pixels. Never accept a file, MIME type, URL or encoded markup.
function pixels(edge:number) {
 const bytes=edge*edge*4;
 return z.string().length(Math.ceil(bytes/3)*4).refine(raw=>{
  if(raw.length!==Math.ceil(bytes/3)*4)return false;
  const data=Buffer.from(raw,'base64');
  return data.length===bytes && data.toString('base64')===raw;
 }).optional();
}
const appearance=z.object({logoRgba:pixels(128),iconRgba:pixels(32),productName:name.min(1),organizationName:name,supportUrl:link,instructionsUrl:link,
 light:hex.refine(v=>luminance('#f3f6f6')/luminance(v)>=4.5),dark:hex.refine(v=>luminance(v)/luminance('#142528')>=4.5),
 setupNotes:z.object({ru:note,en:note}).strict()}).strict().nullable();
const command=z.object({revision:z.number().int().min(0).max(2147483646),settings:appearance}).strict();
export function brandingRoutes(app:FastifyInstance,{db,config}:AppDeps,guard:ReturnType<typeof makeSessionGuard>){
 app.get('/api/branding',async()=>{
  const row=await db.portalBrand.findUniqueOrThrow({where:{id:1}});
  return {revision:row.revision,settings:appearance.parse(row.settings)};
 });
 app.get('/api/admin/branding',{preHandler:[guard,makeRoleGuard(['ADMIN'])]},async()=>{
 const row=await db.portalBrand.findUniqueOrThrow({where:{id:1}});
 return {revision:row.revision,settings:appearance.parse(row.settings)};
});
app.post('/api/admin/branding',{preHandler:[guard,makeRoleGuard(['ADMIN']),makeCsrfGuard()],config:{rateLimit:{max:config.rateLimitStrictMax}}},async req=>{
  const parsed=command.safeParse(req.body);
  if(!parsed.success)throw new ApiError('INVALID_REQUEST','Invalid public appearance',400);
  const {revision,settings}=parsed.data;const actor=req.user!.id;
  return db.$transaction(async tx=>{
   await tx.$queryRaw`SELECT id FROM "User" WHERE id=${actor} FOR UPDATE`;
   if(!await tx.session.count({where:{id:req.sessionId!,userId:actor,expiresAt:{gt:new Date()},user:{role:'ADMIN',enabledByPolicy:true,adminBlocked:false}}}))throw new ApiError('FORBIDDEN','Session changed',403);
   const result=await tx.portalBrand.updateMany({where:{id:1,revision},data:{revision:{increment:1},settings:settings??Prisma.DbNull}});
   if(result.count!==1)throw new ApiError('CONFLICT','Brand changed',409);
   await recordAudit(tx,{actorType:'admin',actorId:String(actor),action:settings?'branding.publish':'branding.reset',success:true,metadata:{revision:revision+1}});
   return {revision:revision+1};
  });
 });
}
