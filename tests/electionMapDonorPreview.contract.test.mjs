import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {MAP_DONOR_SQL,parseMapDonorQuery,readMapDonorPreview} from "../services/electionMapDonorPreview.mjs";
const q={cycle:"2026",state:"LA",candidate_id:"H6LA00001"};
const row=(id,candidate_id=null,state="LA")=>({id,candidate_id,state,candidate_match:Number(candidate_id===q.candidate_id),amount:"100"});
function fake(rows=[],errorAt="",code="XX000") {
 const calls=[],releases=[];
 const pool={connect:async()=>({query:async(sql,values)=>{
   calls.push({sql,values});
   if(sql===errorAt)throw Object.assign(Error("private error"),{code});
   return {rows:sql===MAP_DONOR_SQL?rows:[]};
 },release:d=>releases.push(d)})};
 return {pool,calls,releases};
}
test("strict candidate, state, cycle and query shapes; presidential identity supported",async()=>{
 assert.deepEqual(parseMapDonorQuery(q),{...q,cycle:2026});
 assert.equal(parseMapDonorQuery({...q,candidate_id:"P80001571"}).candidate_id,"P80001571");
 for(const bad of [{...q,cycle:"2027"},{...q,state:"XX"},{...q,candidate_id:""},{...q,search:"x"},{...q,live:"1"},{...q,cycle:["2026"]},{...q,limit:"500"}])
   await assert.rejects(readMapDonorPreview({connect:()=>assert.fail("database accessed")},bad),{code:"INVALID_MAP_DONOR_SCOPE"});
});
test("single bounded SQL read applies cycle, state, published winner, and legacy suppression before ordering",()=>{
 assert.match(MAP_DONOR_SQL,/s\.cycle=\$1/);
 assert.match(MAP_DONOR_SQL,/d\.payload->>'cycle'=\$1::integer::text AND d\.payload->>'state'=\$2/);
 assert.match(MAP_DONOR_SQL,/c\.published_scan_id=d\.scan_id AND c\.lane='donors' AND c\.cycle=\$1/);
 assert.match(MAP_DONOR_SQL,/money_published_scan\('donors',\$1,committee_id\)/);
 assert.match(MAP_DONOR_SQL,/w\.scan_id=d\.scan_id/);
 assert.match(MAP_DONOR_SQL,/d\.source IS DISTINCT FROM 'fec_schedule_a' OR NOT EXISTS/);
 assert.match(MAP_DONOR_SQL,/ORDER BY candidate_match DESC, amount DESC NULLS LAST, id DESC\s+LIMIT 10$/);
 assert.doesNotMatch(MAP_DONOR_SQL,/donors_read\b|COUNT\(|SUM\(|ILIKE|jsonb_populate_record|phone|address_line/);
});
test("candidate matches exclude all state-only rows and return honest scope and count",async()=>{
 const f=fake([row(1,q.candidate_id),row(2)]);
 const r=await readMapDonorPreview(f.pool,q);
 assert.equal(r.match_scope,"candidate");assert.equal(r.returned,1);
 assert.equal(r.complete_inventory,false);assert.equal(r.results[0].id,1);
 assert.deepEqual(f.calls.map(c=>c.sql),["BEGIN READ ONLY","SET LOCAL statement_timeout = '7s'",MAP_DONOR_SQL,"ROLLBACK"]);
 assert.deepEqual(f.calls[2].values,[2026,"LA",q.candidate_id]);
 assert.deepEqual(f.releases,[false]);
});
test("state-only fallback and genuine empty are distinct, without another read",async()=>{
 for(const [rows,scope] of [[[row(1)],"state"],[[],"none"]]){
  const f=fake(rows);const r=await readMapDonorPreview(f.pool,q);
  assert.equal(r.match_scope,scope);assert.equal(r.results.length,rows.length);
  assert.equal(f.calls.filter(c=>c.sql===MAP_DONOR_SQL).length,1);
 }
});
test("timeout and invalid data fail closed; rollback and release",async()=>{
 for(const [f,code] of [[fake([],MAP_DONOR_SQL,"57014"),"MAP_DONOR_READ_TIMEOUT"],[fake([row(1,null,"TX")]),"MAP_DONOR_UNAVAILABLE"],[fake(Array.from({length:11},(_,i)=>row(i))),"MAP_DONOR_UNAVAILABLE"]]){
  await assert.rejects(readMapDonorPreview(f.pool,q),{code});
  assert.equal(f.calls.at(-1).sql,"ROLLBACK");assert.deepEqual(f.releases,[false]);
 }
 const f=fake([],"ROLLBACK");
 await assert.rejects(readMapDonorPreview(f.pool,q),{code:"MAP_DONOR_UNAVAILABLE"});
 assert.deepEqual(f.releases,[true]);
});
test("pool contention times out and releases late connection",async()=>{
 let resolve, released=0;
 const pool={connect:()=>new Promise(r=>{resolve=r;})};
 await assert.rejects(readMapDonorPreview(pool,q,{leaseTimeoutMs:5}),{code:"MAP_DONOR_BUSY"});
 resolve({release:()=>released++});await new Promise(r=>setImmediate(r));
 assert.equal(released,1);
});
test("authenticated finance route mount retained; standalone network delegates bounded read",()=>{
 const read=p=>fs.readFileSync(new URL("../"+p,import.meta.url),"utf8");
 assert.match(read("index.js"),/app\.use\("\/api\/donors", requireAuth, donorsRoutes\)/);
 assert.match(read("middleware/subscriptionEntitlement.middleware.js"),/prefix: "\/donors", entitlement: "finance_intelligence"/);
 const route=read("routes/donors.routes.js");
 assert.match(route,/router\.get\("\/network\/map-preview",[\s\S]*?readMapDonorPreview\(pool, req\.query\)/);
 assert.match(route,/router\.get\("\/network",[\s\S]*?handleDonorNetwork\(req, res\)/);
 assert.match(route,/readDonorNetwork\(pool, req\.query\)/);
 assert.match(read("services/donorNetworkReadSR1332B.mjs"),/readMoneyImportCoverage\(client,"donors",scope\.cycle\)/);
});
test("benchmark rejects writes and invalid scope before importing dotenv or connecting",async()=>{
 const {spawnSync}=await import("node:child_process");
 const {fileURLToPath}=await import("node:url");
 const script=fileURLToPath(new URL("../scripts/benchmarkElectionMapDonorPreviewSR1322.mjs",import.meta.url));
 for(const arg of ["--apply","--audit"]){
   const r=spawnSync(process.execPath,[script,arg],{encoding:"utf8",env:{...process.env,SR1322_STATE:"XX"}});
   assert.equal(r.status,1);
   const result=JSON.parse(r.stdout);assert.equal(result.database_writes,0);assert.equal(result.provider_requests,0);
   assert.equal(result.code,arg==="--apply"?"READ_ONLY_AUDIT_REQUIRED":"INVALID_MAP_DONOR_SCOPE");
 }
});
