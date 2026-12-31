import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {verifySchema,REQUIRED,INDEXES} from "../scripts/verifyReadPathSchemaSR1332A.mjs";
const read=p=>fs.readFileSync(new URL("../"+p,import.meta.url),"utf8");
const plain=x=>JSON.parse(JSON.stringify(x));
function res(){return {code:200,body:null,status(n){this.code=n;return this;},json(b){this.body=plain(b);return this;}};}
function vendorFixture(query){
  const routes=new Map();
  const router={get:(p,...f)=>routes.set("get "+p,f),post:(p,...f)=>routes.set("post "+p,f)};
  const guardSource=read("middleware/authorization.middleware.js").split("export async function assertOwnedWorkspace")[0].replace(/^import[^\n]*\n/,"").replace(/export /g,"");
  const source=read("routes/vendors.routes.js").replace(/^import[^\n]*\n/gm,"").replace("export default router;","");
  const ctx=vm.createContext({express:{Router:()=>router},pool:{query}});
  vm.runInContext(guardSource+"\n"+source,ctx);
  async function call(method,path,request={}){
    const handlers=routes.get(method+" "+path),response=res();
    assert.ok(handlers);
    const req={query:{},...request};
    let pos=0;
    const next=()=>handlers[pos++]?.(req,response,next);
    await next();return response;
  }
  return {call,routes};
}
function selectOnly(sql){assert.match(sql,/^\s*SELECT\b/i);assert.doesNotMatch(sql,/\b(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP|TRUNCATE)\s+(?:TABLE|INDEX|INTO|FROM|vendors|candidate_profiles)\b/i);}
test("vendor listing preserves filter bindings and real counts with exactly three reads; empty never seeds",async()=>{
  const calls=[];
  const f=vendorFixture(async(sql,args)=>{selectOnly(sql);calls.push({sql,args});
    if(/ AS count FROM vendors/.test(sql))return {rows:[{count:0}]};
    if(/AS total_vendors/.test(sql))return {rows:[{total_vendors:0,active_vendors:0}]};
    return {rows:[]};
  });
  const r=await f.call("get","/",{query:{q:"mail",state:"al",category:"Mail",status:"active",page:2,limit:12}});
  assert.equal(r.code,200);assert.deepEqual(r.body.results,[]);assert.equal(r.body.total,0);assert.equal(r.body._live,true);
  assert.equal(calls.length,3);assert.deepEqual(plain(calls[0].args),["mail","AL","Mail","active",12,12]);assert.deepEqual(plain(calls[1].args),["mail","AL","Mail","active"]);
});
test("each vendor dropdown uses a single read; missing relation errors do not trigger schema repairs",async()=>{
  const calls=[];
  const f=vendorFixture(async sql=>{selectOnly(sql);calls.push(sql);return {rows:[]};});
  for(const p of ["/states","/dropdowns/categories","/dropdowns/statuses"]){
    const r=await f.call("get",p);assert.equal(r.code,200);assert.deepEqual(r.body.results,[]);
  }
  assert.equal(calls.length,3);
  let failed=0;
  const bad=vendorFixture(async sql=>{selectOnly(sql);failed++;throw Error("missing relation");});
  assert.equal((await bad.call("get","/states")).code,500);assert.equal(failed,1);
});
test("scoring binds current firm only, rejects missing firm before querying, preserves per-firm resolved task",async()=>{
  const calls=[];
  const f=vendorFixture(async(sql,args)=>{
    selectOnly(sql);calls.push({sql,args});
    if(/FROM tasks/.test(sql)){
      assert.match(sql,/WHERE firm_id = \$1/);
      return {rows:[{id:args[0]===7?77:88,vendor_action_id:"vendor-gap-0",updated_at:"2026-12-31"}]};
    }
    if(/AS watch_count/.test(sql))return {rows:[{state:"AL",vendor_count:1,active_count:1,watch_count:0,category_count:1,total_contract_value:"0"}]};
    return {rows:[]};
  });
  assert.equal((await f.call("get","/intelligence/scoring",{query:{firm_id:7}})).code,403);
  assert.equal(calls.length,0);
  for(const [id,role] of [[7,"platform_admin"],[8,"firm_admin"]]){
    const r=await f.call("get","/intelligence/scoring",{user:{firm_id:id,role},query:{firm_id:999}});
    assert.equal(r.code,200);assert.equal(r.body.resolved_gaps[0].resolved_by_task_id,id===7?77:88);
    assert.equal(r.body.summary.resolved_gap_states,1);
  }
  assert.equal(calls.length,8);assert.deepEqual(plain(calls.filter(x=>/FROM tasks/.test(x.sql)).map(x=>x.args)),[[7],[8]]);
});
test("operator-only explicit vendor schema provisioning remains available but never creates sample records",async()=>{
  const calls=[];
  const f=vendorFixture(async sql=>{calls.push(sql);assert.match(sql,/^\s*(?:CREATE|ALTER)\b/);return {rows:[]};});
  assert.equal((await f.call("post","/import",{user:{role:"firm_admin"}})).code,403);assert.equal(calls.length,0);
  assert.equal((await f.call("post","/import",{user:{role:"platform_admin"}})).code,200);
  assert.equal(calls.length,26);
  assert.doesNotMatch(read("routes/vendors.routes.js"),/seedVendorsIfEmpty|manual_live_seed|INSERT INTO vendors/);
  assert.equal(f.routes.get("post /intelligence/dispatch-alerts").length,2);
});
function candidateFixture(query){
  const source=read("services/candidates.service.js").replace(/^import[^\n]*\n/gm,"").replace(/export /g,"");
  return vm.runInNewContext(source+"\n({fetchCandidates,fetchCandidateById,fetchCandidateContacts,getCandidateContactCoverage})",{pool:{query},configuredFederalElectionCycle:v=>Number(v||2026)});
}
test("candidate list, detail, contacts and coverage use only existing SELECTs and retain manual staff values",async()=>{
  const calls=[];
  const candidate={id:12,full_name:"Fixture",campaign_manager_name:"Manual manager",chief_of_staff_name:"Manual staff",admin_locked:true,locked_fields:{campaign_manager_name:true}};
  const f=candidateFixture(async(sql,args)=>{
    selectOnly(sql);calls.push({sql,args});
    if(/COUNT\(\*\)/.test(sql))return {rows:[{total:1}]};
    return {rows:[candidate]};
  });
  const list=await f.fetchCandidates({cycle:2028,state:"AL",page:2,limit:10});
  assert.equal(list.total,1);assert.equal(list.results[0].campaign_manager_name,"Manual manager");
  assert.equal(calls.length,2);assert.deepEqual(plain(calls[0].args),[2028,"AL",10,10]);
  const detail=await f.fetchCandidateById(12);
  assert.equal(detail.profile.chief_of_staff_name,"Manual staff");assert.equal(detail.profile.campaign_manager_name,"Manual manager");assert.equal(detail.profile.admin_locked,true);
  assert.equal((await f.fetchCandidateContacts(12)).candidate_id,12);
  assert.equal((await f.getCandidateContactCoverage({state:"AL"})).total,1);
  assert.equal(calls.length,5);
});
test("missing candidate remains not found and database failures stay visible without DDL",async()=>{
  const empty=candidateFixture(async sql=>{selectOnly(sql);return {rows:[]};});
  assert.equal(await empty.fetchCandidateById(12),null);
  let calls=0;
  const broken=candidateFixture(async sql=>{selectOnly(sql);calls++;throw Error("missing column");});
  await assert.rejects(broken.fetchCandidateById(12),/missing column/);assert.equal(calls,1);
});
test("candidate and vendor authenticated mounts and platform campaign-team guard remain unchanged",()=>{
  const source=read("index.js");
  assert.match(source,/app.use\("\/api\/vendors", requireAuth, vendorsRoutes\)/);
  assert.match(source,/app.use\("\/api\/candidates", requireAuth, candidatesRoutes\)/);
  assert.match(read("routes/candidates.routes.js"),/router.patch\("\/:id\/campaign-team", requireCurrentRoles\("platform_admin", "super_admin"\), createCampaignTeamHandler\(pool\)\)/);
});
function catalogFixture({readonly=true,missing=false,indexMissing=false,rollbackFailure=false,queryFailure=false}={}){
  const calls=[];
  const client={async query(sql,args){
    calls.push(sql);
    if(sql.startsWith("SHOW"))return {rows:[{transaction_read_only:readonly?"on":"off"}]};
    if(sql.startsWith("ROLLBACK")&&rollbackFailure)throw Error("rollback");
    if(sql.includes("AS readable_visible_table")){
      if(queryFailure)throw Error("catalog failed");
      assert.deepEqual(args,[Object.keys(REQUIRED)]);
      return {rows:Object.entries(REQUIRED).map(([name,columns])=>({name,readable_visible_table:true,columns:missing&&name==="vendors"?columns.slice(1):columns}))};
    }
    if(sql.includes("SELECT EXISTS")){
      assert.equal(args.length,3);assert.match(sql,/indisvalid AND i.indisready AND i.indislive/);assert.match(sql,/indpred IS NULL AND i.indexprs IS NULL/);
      return {rows:[{verified:!indexMissing}]};
    }
    assert.match(sql,/^(?:BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY|SET LOCAL|ROLLBACK)/);return {rows:[]};
  }};
  return {client,calls};
}
test("schema preflight checks full candidate/vendor columns, task firm scope, required indexes and rolls back",async()=>{
  const f=catalogFixture();const result=await verifySchema(f.client);
  assert.equal(result.ready,true);assert.equal(result.read_only_transaction_confirmed,true);assert.equal(REQUIRED.candidate_profiles.length,33);assert.equal(REQUIRED.vendors.length,23);
  assert.equal(result.indexes.length,INDEXES.length);assert.equal(f.calls.at(-1),"ROLLBACK");
  for(const opts of [{missing:true},{indexMissing:true}])assert.equal((await verifySchema(catalogFixture(opts).client)).ready,false);
});
test("unverified read-only, query failure and rollback uncertainty block readiness",async()=>{
  const f=catalogFixture({readonly:false});await assert.rejects(verifySchema(f.client),{code:"SR1332A_READ_ONLY_NOT_VERIFIED"});assert.equal(f.calls.at(-1),"ROLLBACK");assert.equal(f.calls.some(x=>x.includes("AS readable_visible_table")),false);
  const broken=catalogFixture({queryFailure:true});await assert.rejects(verifySchema(broken.client),/catalog failed/);assert.equal(broken.calls.at(-1),"ROLLBACK");
  await assert.rejects(verifySchema(catalogFixture({rollbackFailure:true}).client),{code:"SR1332A_ROLLBACK_FAILED"});
});
test("CLI preview and prohibited flags do not load database dependencies",()=>{
  const file=fileURLToPath(new URL("../scripts/verifyReadPathSchemaSR1332A.mjs",import.meta.url));
  for(const [args,expected] of [[["--preview"],0],[["--apply"],1],[["--audit","--write"],1]]){
    const r=spawnSync(process.execPath,[file,...args],{encoding:"utf8"});
    assert.equal(r.status,expected,r.stderr);assert.equal(JSON.parse(r.stdout).database_connections,0);
  }
});
