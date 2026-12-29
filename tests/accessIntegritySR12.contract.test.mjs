import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import crypto from "node:crypto";
import {makeResetToken,resetTokenDigest,resetResponse,validResetPassword,redeemResetToken} from "../services/passwordRecoverySR12.mjs";
const read=p=>fs.readFileSync(new URL("../"+p,import.meta.url),"utf8");
function load(file,provided={}) {
 const routes=[];
 const router={use(...args){routes.push(["use",...args]);}};
 for(const method of ["get","post","put","patch","delete"])router[method]=(...args)=>routes.push([method,...args]);
 const context=vm.createContext({console:{error(){},warn(){},log(){}},process:{env:{NODE_ENV:"production"}},Buffer,crypto,
  express:{Router:()=>router,raw:()=>()=>{}},...provided});
 const code=read(file).replace(/^import[\s\S]*?;\s*$/gm,"").replace(/export default [\s\S]*?;\s*$/gm,"").replace(/\bexport\s+(?=(async\s+)?function|const|let|class)/g,"");
 vm.runInContext(code,context);
 return {context,route(method,path){const row=routes.find(x=>x[0]===method&&x[1]===path);assert(row,path);return row.slice(2);}};
}
const response=()=>({code:200,status(n){this.code=n;return this;},json(body){this.body=body;return this;}});
function equalResponse(a,b){assert.deepEqual(JSON.parse(JSON.stringify(a)),JSON.parse(JSON.stringify(b)));}
test("new reset credentials contain random entropy and only derived digests are stored; legacy plain values are not digests",()=>{
 const a=makeResetToken(),b=makeResetToken();
 assert.match(a.token,/^[a-f0-9]{64}$/);assert.notEqual(a.token,b.token);
 assert.equal(resetTokenDigest(a.token),a.digest);assert.notEqual(a.digest,a.token);
 assert.equal(resetTokenDigest(a.digest),null);assert.equal(resetTokenDigest({token:a.token}),null);
 assert(validResetPassword("abcdefgh"));assert(!validResetPassword("é".repeat(37)));
});
function authRouter({smtp=true,user={id:1,email:"fixture@example.test",first_name:"Fixture"},mailFails=false}={}) {
 const calls=[];let mailArgs,hashes=0;
 const {context,route}=load("routes/auth.routes.js",{
  requireAuth(){},requirePlatformOperator(){},getJwtSecret:()=>"fixture-secret",normalizeFirmSignupRole:x=>x,
  makeResetToken,resetResponse,resetTokenDigest,validResetPassword,redeemResetToken,
  nodemailer:{createTransport:()=>({sendMail:async args=>{mailArgs=args;if(mailFails)throw Error("fixture mail failed");}})},
  bcrypt:{hash:async()=>{hashes++;return "fixture-hash";},compare:async()=>true},
  jwt:{sign:()=> "fixture-token"}
 });
 Object.assign(context.process.env,smtp?{SMTP_HOST:"fixture",SMTP_USER:"fixture",SMTP_PASS:"fixture"}:{});
 context.fixtureQuery=async(sql,args)=>{calls.push({sql,args});return {rows:sql.includes("SELECT id, first_name, email FROM users")?(user?[user]:[]):[]};};
 vm.runInContext("safeQuery=fixtureQuery;ensureAuthTables=async()=>{};",context);
 return {route,calls,get mail(){return mailArgs;},get hashes(){return hashes;}};
}
test("email-only public recovery has identical responses for missing account, SMTP absence, success and delivery failure",async()=>{
 const outcomes=[];
 for(const config of [{smtp:false},{user:null},{},{mailFails:true}]){
  const fixture=authRouter(config),res=response();
  await fixture.route("post","/forgot-password").at(-1)({body:{email:"fixture@example.test"}},res);
  assert.equal(res.code,200);equalResponse(res.body,resetResponse());outcomes.push(res.body);
  if(config.smtp===false)assert.equal(fixture.calls.length,0);
  if(fixture.mail){
   const token=fixture.mail.text.match(/token=([a-f0-9]{64})/)[1];
   const insert=fixture.calls.find(x=>x.sql.startsWith("INSERT INTO password_reset_tokens"));
   assert.equal(insert.args[2],resetTokenDigest(token));assert.notEqual(insert.args[2],token);
   assert(!JSON.stringify(res.body).includes(token));
   if(config.mailFails)assert(fixture.calls.some(x=>x.sql.startsWith("UPDATE password_reset_tokens")));
  }
 }
});
test("public reset route rejects malformed credential and out-of-range password before SQL or bcrypt",async()=>{
 const f=authRouter();for(const body of [{token:"wrong",password:"abcdefgh"},{token:"a".repeat(64),password:"short"},{token:"a".repeat(64),password:"x".repeat(73)}]){
  const res=response();await f.route("post","/reset-password").at(-1)({body},res);assert.equal(res.code,400);}
 assert.equal(f.calls.length,0);assert.equal(f.hashes,0);
});
function mockReset({found=true,active=true,claimed=true,update=true,commitFailure=false}={}){
 const calls=[];let released;
 const client={async query(sql,args){calls.push([sql,args]);
  if(sql.startsWith("SELECT user_id"))return {rows:found?[{user_id:1}]:[]};
  if(sql.startsWith("SELECT id FROM users"))return {rows:active?[{id:1}]:[]};
  if(sql.includes("RETURNING id")&&sql.startsWith("UPDATE password_reset_tokens"))return {rows:claimed?[{id:4}]:[]};
  if(sql.startsWith("UPDATE users"))return {rows:update?[{id:1}]:[]};
  if(sql==="COMMIT"&&commitFailure)throw Error("uncertain");return {rows:[]};
 },release(x){released=x;}};
 return {pool:{connect:async()=>client},calls,get released(){return released;}};
}
test("reset claims exactly once, locks the current active user and updates password and sibling tokens in one transaction",async()=>{
 const f=mockReset(),digest=resetTokenDigest("a".repeat(64));
 assert(await redeemResetToken(f.pool,digest,"fixture-hash"));
 assert.equal(f.calls[0][0],"BEGIN");assert.match(f.calls[2][0],/FOR UPDATE/);
 assert.match(f.calls[3][0],/used_at IS NULL AND expires_at>NOW\(\)/);
 assert.deepEqual(f.calls[4][1],["fixture-hash",1]);assert.equal(f.calls.at(-1)[0],"COMMIT");
 assert.equal(f.released,false);
});
test("expired, already-used, missing and inactive accounts stop without password writes; errors roll back",async()=>{
 for(const cfg of [{found:false},{active:false},{claimed:false}]){
  const f=mockReset(cfg);assert.equal(await redeemResetToken(f.pool,resetTokenDigest("a".repeat(64)),"fixture"),false);
  assert(!f.calls.some(([sql])=>sql.startsWith("UPDATE users")));assert.equal(f.calls.at(-1)[0],"ROLLBACK");
 }
 const f=mockReset({update:false});await assert.rejects(()=>redeemResetToken(f.pool,resetTokenDigest("a".repeat(64)),"fixture"));
 assert.equal(f.calls.at(-1)[0],"ROLLBACK");
 const uncertain=mockReset({commitFailure:true});await assert.rejects(()=>redeemResetToken(uncertain.pool,resetTokenDigest("a".repeat(64)),"fixture"));
 assert.equal(uncertain.released,true);
});
test("auth uses database account status and rejects disabled accounts even with signed claims",async()=>{
 for(const is_active of [true,false]) {
  const f=load("middleware/auth.middleware.js",{process:{env:{NODE_ENV:"production",JWT_SECRET:"fixture"}},jwt:{verify:()=>({id:1,firm_id:99,role:"platform_admin"})},
   pool:{query:async sql=>({rows:sql.includes("FROM users")?[{id:1,firm_id:7,role:"user",is_active}]:[{id:7,plan_tier:"starter"}]})}});
  const req={headers:{authorization:"Bearer fixture"},query:{}},res=response();let passed=false;
  await f.context.requireAuth(req,res,()=>{passed=true;});assert.equal(passed,is_active);
  if(passed){assert.equal(req.user.firm_id,7);assert.equal(req.user.role,"user");}else assert.equal(res.code,401);
 }
});
test("account information and database diagnostics use the shared current auth boundary",()=>{
 const f=authRouter(),auth=f.route("get","/me"),debug=f.route("get","/debug/db");
 assert.equal(auth[0].name,"requireAuth");assert.equal(debug[0].name,"requireAuth");assert.equal(debug[1].name,"requirePlatformOperator");
 const res=response();auth.at(-1)({user:{id:1,firm_id:7,role:"user",firm_status:"active",stripe_customer_id:"hidden"}},res);
 assert.equal(res.body.firm_id,7);assert.equal(res.body.status,"active");assert.equal(res.body.stripe_customer_id,undefined);
 assert.match(read("routes/auth.routes.js"),/const secret = getJwtSecret\(\)/);
});
test("workspace onboarding all four routes check current tenant before reading or writing",async()=>{
 let queries=[];
 const auth=()=>{},f=load("routes/workspaceOnboarding.routes.js",{requireAuth:auth,currentFirmId:r=>r.user?.firm_id,
  positiveId:x=>Number.isInteger(Number(x))&&Number(x)>0?Number(x):null,
  assertOwnedWorkspace:async(id,firm)=>{queries.push([id,firm]);return id===8&&firm===7?{id}:null;}});
 for(const [method,path] of [["get","/:workspaceId/onboarding-checklist"],["get","/:workspaceId/onboarding-activity"],["put","/:workspaceId/onboarding-checklist/:itemId"],["delete","/:workspaceId/onboarding-checklist"]]){
  const handlers=f.route(method,path);assert.equal(handlers[0],auth);assert.equal(handlers[1].name,"requireOwnedWorkspace");
  for(const [id,firm,status,allowed] of [["8",7,200,true],["8",99,404,false],["8",null,403,false],["1.5",7,400,false]]){
   let next=false;const res=response();await handlers[1]({user:{firm_id:firm},params:{workspaceId:id},body:{firm_id:7}},res,()=>next=true);assert.equal(next,allowed);assert.equal(res.code,status);
  }
 }
 assert(queries.some(q=>q[1]===99));
});
test("billing sessions, private billing detail and portal administration require current role and firm",()=>{
 const auth=()=>{},admin=()=>{},firm=()=>{};
 for(const [file,routes] of [["routes/billing.routes.js",[["get","/debug/me"],["post","/checkout-session"],["post","/portal-session"]]],["routes/clientPortal.routes.js",[["get","/admin/clients"],["post","/admin/clients"],["put","/admin/clients/:id"],["put","/admin/clients/:id/revoke"]]]]){
  const f=load(file,{requireAuth:auth,requireFirmAdministrator:admin,requireFirmContext:firm});
  for(const [method,path] of routes){assert.deepEqual(f.route(method,path).slice(0,3),[auth,admin,firm]);}
 }
 assert(!read("routes/billing.routes.js").includes("req.headers.origin"));
});
test("case-insensitive Express routes retain the same subscription rule",async()=>{
 const calls=[];const f=load("middleware/subscriptionEntitlement.middleware.js",{requireAuth:(req,res,next)=>next(),resolveFirmEntitlements:async()=>({plan:"free",entitlements:[]}),hasEntitlement:()=>false,consumeUsage:async()=>{throw Error("unexpected");}});
 for(const path of ["/political-signals","/POLITICAL-SIGNALS/directory","/Billing-not-mapped"]){
  const res=response();await f.context.subscriptionEntitlementGateway({path,user:{firm_id:7},method:"GET"},res,()=>calls.push(path));
  if(path.includes("not-mapped"))assert.equal(res.code,200);else assert.equal(res.code,403);
 }
 assert.deepEqual(calls,["/Billing-not-mapped"]);
});
test("inactive or missing firms receive only free capabilities; active legacy plan and explicit past-due policy preserved",async()=>{
 let reads=0;const f=load("services/subscriptionEntitlements.service.js",{pool:{query:async()=>{reads++;return {rows:[{entitlement_key:"advanced_ai",enabled:true}]};}}});
 for(const [firmId,user] of [[null,{}],[7,{firm_status:"inactive"}],[7,{subscription_status:"canceled"}],[7,{subscription_status:"unpaid"}]]){
  const r=await f.context.resolveFirmEntitlements({firmId,user,planTier:"enterprise"});assert.equal(r.plan,"free");assert(!r.entitlements.includes("advanced_ai"));
 }
 assert.equal(reads,0);
 const r=await f.context.resolveFirmEntitlements({firmId:7,user:{firm_status:"active"},planTier:"starter"});assert.equal(r.plan,"starter");assert(r.entitlements.includes("basic_ai_briefings"));
 const past=await f.context.resolveFirmEntitlements({firmId:7,user:{subscription_status:"past_due"},planTier:"pro"});assert.equal(past.plan,"pro");
});
test("access logs omit query and client portal credentials",()=>{
 const index=read("index.js");const a=index.indexOf('morgan.token("vs-safe-path"'),b=index.indexOf("app.use(morgan",a);
 let format;vm.runInNewContext(index.slice(a,b),{morgan:{token(_name,fn){format=fn;}}});
 assert.equal(format({originalUrl:"/api/public/invite?token=fixture"}),"/api/public/invite");
 assert.equal(format({originalUrl:"/api/CLIENT-PORTAL/public/fixture"}),"/api/CLIENT-PORTAL/public/[redacted]");
 assert(!index.slice(b,index.indexOf("app.post",b)).includes(":url"));
});
test("read-only schema preflight checks transaction and reports configuration presence without secrets",async()=>{
 const {auditSchema}=await import("../scripts/verifyAccessIntegritySR12.mjs");
 const fields=[["users","id","integer"],["users","is_active","boolean"],["users","password_hash","text"],["users","firm_id","integer"],["firms","id","integer"],["firms","plan_tier","text"],["firms","status","text"],["firms","subscription_status","text"]];
 const calls=[];let released=false;
 const pool={connect:async()=>({query:async sql=>{calls.push(sql);return {rows:sql==="SHOW transaction_read_only"?[{transaction_read_only:"on"}]:sql.includes("information_schema")?fields.map(([table_name,column_name,data_type])=>({table_name,column_name,data_type})):[]};},release(){released=true;}})};
 const r=await auditSchema(pool,{JWT_SECRET:"fixture-only",SMTP_HOST:"fixture",SMTP_USER:"fixture",SMTP_PASS:"fixture"});
 assert.equal(r.ok,true);assert.equal(r.read_only_transaction_confirmed,true);assert.equal(r.smtp_settings_present,true);assert.equal(r.smtp_delivery_verified,false);assert(!JSON.stringify(r).includes("fixture-only"));assert.equal(calls[0],"BEGIN READ ONLY");assert.equal(calls.at(-1),"ROLLBACK");assert(released);
 fields.splice(1,1);const missing=await auditSchema(pool,{JWT_SECRET:"fixture-only"});assert.equal(missing.ok,false);assert(missing.missing_or_incompatible_schema.includes("users.is_active"));
});

test("only explicit platform administrator roles bypass paid plans; firm admins and email allowlists do not",async()=>{
 const f=load("services/subscriptionEntitlements.service.js",{process:{env:{PLATFORM_ADMIN_EMAILS:"owner@example.test"}},pool:{query:async()=>({rows:[]})}});
 for(const role of ["admin","firm_admin","user","owner","platform_operator"]){
  const r=await f.context.resolveFirmEntitlements({firmId:7,planTier:"starter",user:{role,email:"owner@example.test"}});
  assert.equal(r.platformAdmin,false,role);assert.equal(r.plan,"starter",role);assert(!r.entitlements.includes("advanced_ai"),role);
 }
 for(const role of ["platform_admin","super_admin"]){
  const r=await f.context.resolveFirmEntitlements({firmId:7,planTier:"free",user:{role,subscription_status:"canceled"}});
  assert.equal(r.platformAdmin,true);assert.equal(r.plan,"enterprise");assert(r.entitlements.includes("advanced_ai"));
 }
});
test("legacy plan guard uses resolved current user instead of JWT or cached plan",async()=>{
 const f=load("middleware/requirePlan.js",{isPlatformAdmin:u=>u.role==="platform_admin",normalizePlan:x=>x,resolveFirmEntitlements:async()=>({plan:"starter"})});
 for(const [user,passed] of [[{id:1,role:"admin",firm_id:7},false],[{id:1,role:"platform_admin",firm_id:7},true],[null,false]]){
  let allowed=false;const res=response();
  await f.context.requirePlan("enterprise")({user,auth:{planTier:"enterprise"}},res,()=>{allowed=true;});
  assert.equal(allowed,passed);if(!passed)assert.equal(res.code,user?403:401);
 }
});
test("owner preflight verifies exact active account, uses bound parameters and never grants rights",async()=>{
 const {auditOwner}=await import("../scripts/verifyPlatformOwnerSR12.mjs");
 for(const [role,firm_id,is_active,resultCount,ready] of [["platform_admin",7,true,1,true],["admin",7,true,1,false],["platform_admin",8,true,1,false],["super_admin",7,false,1,false],["platform_admin",7,true,2,false]]){
  const calls=[];const client={async query(sql,args){
   calls.push([sql,args]);
   if(sql.startsWith("SHOW"))return {rows:[{transaction_read_only:"on"}]};
   if(sql.startsWith("SELECT u.id"))return {rows:Array.from({length:resultCount},()=>({id:4,firm_id,role,is_active,firm_exists:true}))};
   if(sql.startsWith("SELECT lower"))return {rows:[{role:"platform_admin",n:1}]};
   return {rows:[]};
  },release(){}};
  const report=await auditOwner({connect:async()=>client},"owner@example.test","7");
  assert.equal(report.platform_role_ready,ready);assert.equal(report.role_changes,0);
  assert(!JSON.stringify(report).includes("owner@example.test"));assert.deepEqual(calls[3][1],["owner@example.test"]);assert.equal(calls.at(-1)[0],"ROLLBACK");
  assert(!calls.some(([sql])=>/^(UPDATE|INSERT|DELETE|ALTER|CREATE)/i.test(sql)));
 }
});
