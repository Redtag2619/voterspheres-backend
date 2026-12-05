import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const read=rel=>fs.readFileSync(new URL(rel,import.meta.url),'utf8');
const strip=s=>s.replace(/^import[\s\S]*?;\s*/gm,'').replace(/export /g,'');
function harness({owned=true,broken=false}={}){
 let status=200,body,reads=0,ownership=[];
 const req={user:{firm_id:7},query:{workspace_id:'12'},body:{}};
 const res={status(n){status=n;return this;},json(x){body=x;return this;}};
 const c=vm.createContext({currentFirmId:r=>r.user?.firm_id,assertOwnedWorkspace:async(id,firm)=>{ownership.push([id,firm]);return owned?{id}:null;},
 getAutonomousCampaignOperations:async id=>{reads++;if(broken)throw Error('secret');return {plans:[],alerts:[],playbooks:[]};},getAutonomousCampaignOperationsHealth:async id=>({workspace_id:id})});
 vm.runInContext(strip(read('../controllers/autonomousCampaignOperations.controller.js'))+';globalThis.seedAutonomousCampaignOperationsController = seedAutonomousCampaignOperationsController; globalThis.generateAutonomousOperationPlanController = generateAutonomousOperationPlanController;',c);
 return {c,req,res,result:()=>({status,body,reads,ownership})};
}
test('actual controller binds explicit workspace to authenticated firm',async()=>{
 const h=harness();await h.c.getAutonomousCampaignOperationsController(h.req,h.res);const r=h.result();assert.equal(r.status,200);assert.deepEqual(r.ownership,[[12,7]]);assert.equal(r.body.workspace_id,12);assert.equal(r.reads,1);
});
test('foreign workspace, missing firm, absent/malformed/conflicting IDs fail before command reads',async()=>{
 const cases=[{owned:false,status:404},{firm:null,status:403},{id:undefined,status:400},{id:'12junk',status:400},{id:['12','13'],status:400},{id:'9007199254740993',status:400},{body:'13',status:400}];
 for(const row of cases){const h=harness(row);if('firm'in row)h.req.user.firm_id=row.firm;if('id'in row)h.req.query.workspace_id=row.id;if(row.body)h.req.body.workspace_id=row.body;
 await h.c.getAutonomousCampaignOperationsController(h.req,h.res);assert.equal(h.result().status,row.status);assert.equal(h.result().reads,0);}
});
test('command errors return 503 and no sample payload',async()=>{const h=harness({broken:true});await h.c.getAutonomousCampaignOperationsController(h.req,h.res);assert.equal(h.result().status,503);assert.equal(h.result().body.plans,undefined);assert.doesNotMatch(JSON.stringify(h.result().body),/secret/);});
test('sample mutation endpoints are unavailable after ownership validation',async()=>{for(const name of ['seedAutonomousCampaignOperationsController','generateAutonomousOperationPlanController']){const h=harness();await h.c[name](h.req,h.res);assert.equal(h.result().status,409);assert.equal(h.result().reads,0);assert.equal(h.result().ownership.length,1);}});
test('actual routes authenticate every endpoint and protect mutations with admin guard',()=>{
 const calls=[];const requireAuth=()=>{},requireFirmContext=()=>{},requireFirmAdministrator=()=>{};
 const router={use:(...x)=>calls.push(['use',...x]),get:(...x)=>calls.push(['get',...x]),post:(...x)=>calls.push(['post',...x])};
 const c=vm.createContext({express:{Router:()=>router},requireAuth,requireFirmContext,requireFirmAdministrator,getAutonomousCampaignOperationsController(){},getAutonomousCampaignOperationsHealthController(){},seedAutonomousCampaignOperationsController(){},generateAutonomousOperationPlanController(){}});
 vm.runInContext(strip(read('../routes/autonomousCampaignOperations.routes.js')).replace('default router;',''),c);
 assert.deepEqual(calls[0],['use',requireAuth,requireFirmContext]);assert.equal(calls.filter(x=>x[0]==='post').every(x=>x[2]===requireFirmAdministrator),true);
});
test('actual GET service executes SELECTs only and preserves empty data without seeding',async()=>{
 const queries=[];const c=vm.createContext({pool:{query:async sql=>{queries.push(sql);assert.match(sql.trim(),/^SELECT/);return {rows:[]};}},console:{error(){}}});
 vm.runInContext(strip(read('../services/autonomousCampaignOperations.service.js')),c);
 const result=await c.getAutonomousCampaignOperations(12);assert.equal(queries.length,4);assert.equal(result.plans.length,0);assert.equal(result.alerts.length,0);assert.equal(result.playbooks.length,0);assert.equal(result.summary.activeOperationPlans,0);
});
test('actual GET propagates database failure instead of returning samples',async()=>{
 const c=vm.createContext({pool:{query:async()=>{throw Error('DB unavailable');}},console:{error(){}}});vm.runInContext(strip(read('../services/autonomousCampaignOperations.service.js')),c);await assert.rejects(c.getAutonomousCampaignOperations(12),/DB unavailable/);
});
test('same-title plans remain separate and each receives only its own tasks',async()=>{
 const plans=[{id:1,title:'Repeated plan',workspace_id:12},{id:2,title:'Repeated plan',workspace_id:12}];
 const c=vm.createContext({pool:{query:async(sql,values)=>{
   assert.match(sql.trim(),/^SELECT/);assert.deepEqual(Array.from(values),[12]);
   if(sql.includes('FROM autonomous_operations_plans'))return {rows:plans};
   if(sql.includes('FROM autonomous_operations_tasks'))return {rows:[{id:51,plan_id:1},{id:52,plan_id:2}]};
   return {rows:[]};
 }},console:{error(){}}});
 vm.runInContext(strip(read('../services/autonomousCampaignOperations.service.js')),c);
 const result=await c.getAutonomousCampaignOperations(12);assert.equal(result.plans.length,2);
 assert.equal(result.plans[0].tasks[0].id,51);assert.equal(result.plans[1].tasks[0].id,52);
});
