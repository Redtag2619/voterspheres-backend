import test from "node:test";
import assert from "node:assert/strict";
import {createTrackedImporter,readHistory,normalizeRequest,sanitizeOutcome} from "../services/politicalSignalIngestionHistory.mjs";
import {COLUMNS,CONSTRAINTS,CREATE_INDEX_SQL,CREATE_TABLE_SQL,migrateHistory} from "../services/politicalSignalHistorySchema.mjs";
import {INDEX_PREDICATE} from "../services/politicalSignalIntegrity.mjs";
import {DEFAULT_FEEDS,createNewsImporter} from "../services/politicalSignalNewsCore.mjs";
import {createFecImporter} from "../services/politicalSignalFecObservations.mjs";
const t="2026-12-29T10:00:00.000Z";
const c=(scanned=0,inserted=0,skipped=0,withheld=0,failed=0)=>({scanned,inserted,skipped,withheld,failed});
const r=(firm=7,status="no_source_rows",extra={})=>({firm_id:firm,ok:true,status,...c(),source_rows:0,unprocessed:0,...extra});
const result=rows=>({rows});
function fixture(options={}){
 let installed=options.installed??true,pending=false,readOnly=false,clock=Date.parse(t),released=null;
 const rows=[],calls=[];
 const now=()=>new Date(clock+=1000).toISOString();
 const db={rows,calls,get installed(){return installed},get released(){return released},
 async connect(){return db},release(destroy){released=destroy},
 async query(sql,args=[]){
  calls.push([sql,args]);
  if(/^BEGIN/.test(sql)){readOnly=sql.endsWith("READ ONLY");return result([])}
  if(/^SET LOCAL/.test(sql))return result([]);
  if(sql.includes("current_setting('transaction_read_only')"))return result([{read_only:options.badRead?"off":readOnly?"on":"off",isolation:"repeatable read",row_security:"off"}]);
  if(sql.includes("NI22 migration preflight"))return result([{db_name:"test",db_user:"operator",server_address:"local_socket",server_port:0,firm_oid:"10",signal_oid:"20",firm_key_valid:!options.badBaseline,history_exists:installed,history_index_exists:installed||!!options.conflictingIndex,pk_name_exists:installed}]);
  if(sql.includes("NI22 history relation"))return result(installed||pending?[{valid:!options.badSchema}]:[]);
  if(sql.includes("NI22 history columns"))return result(COLUMNS.map(([name,type,required])=>({name,type,required,unexpected_default:false})));
  if(sql.includes("NI22 history constraints"))return result(CONSTRAINTS.map(([name,type,definition])=>({name,type,definition,validated:true,deferrable:false})));
  if(sql.includes("NI22 history index"))return result([{valid:true,definition:CREATE_INDEX_SQL}]);
  if(sql.includes("pg_get_expr(i.indpred"))return result([{valid:!options.badIndex,amname:"btree",first_key:"firm_id",second_key:"(metadata ->> 'dedupe_key'::text)",predicate:INDEX_PREDICATE}]);
  if(sql===CREATE_TABLE_SQL){assert.equal(readOnly,false);pending=true;return result([])}
  if(sql===CREATE_INDEX_SQL){assert.equal(readOnly,false);if(options.ddlFails)throw Error("private");return result([])}
  if(sql==="COMMIT"){if(options.commitFails)throw Error("private");installed=installed||pending;pending=false;return result([])}
  if(sql==="ROLLBACK"){pending=false;if(options.rollbackFails)throw Error("private");return result([])}
  if(sql.startsWith("SELECT id FROM public.firms"))return result([7,8].includes(args[0])?[{id:args[0]}]:[]);
  if(sql.includes("NI22 durable run start")){
   if(options.startFails)throw Error("secret");
   const [firm_id,run_id,kind,requested_limit,feeds]=args;
   rows.push({firm_id,run_id,kind,started_at:now(),completed_at:null,requested_limit,requested_feeds:JSON.parse(feeds),outcome:null});
   return result([{run_id}]);
  }
  if(sql.includes("NI22 terminal receipt")){
   if(options.finishFails)throw Error("secret");
   const [firm,id,outcome]=args, row=rows.find(x=>x.firm_id===firm&&x.run_id===id&&x.completed_at===null);
   if(!row)return result([]);
   row.completed_at=now();row.outcome=JSON.parse(outcome);return result([{run_id:id}]);
  }
  if(sql.includes("NI22 scoped run history")){
   assert.equal(readOnly,true);assert.equal(args[2],101);
   return result(rows.filter(x=>x.firm_id===args[0]&&x.kind===args[1]).sort((a,b)=>b.started_at.localeCompare(a.started_at)).slice(0,args[2]));
  }
  if(sql.includes("FROM public.candidates")){if(options.fecUnavailable)throw Error("private");return result(options.candidates??[])}
  if(sql.includes("INSERT INTO public.political_signals")){if(options.signalWriteFails)throw Error("private");return result(options.duplicate?[]:[{id:1}])}
  throw Error("unexpected query "+sql);
 }};
 return db;
}
const run=(db,kind="fec",impl=async({firmId})=>r(firmId))=>createTrackedImporter(db,kind,impl);
const rss="<rss><channel><item><title>Example</title><link>https://example.com/article</link></item></channel></rss>";
test("explicit firm, approved feed and limit validation before ledger or importer",async()=>{
 const db=fixture();const fn=run(db,"news",()=>assert.fail());
 for(const input of [{},{firmId:0},{firmId:7,feeds:["https://elsewhere.test"]},{firmId:7,limitPerFeed:101}])await assert.rejects(fn(input));
 assert.equal(db.calls.length,0);await assert.rejects(fn({firmId:99}));assert.equal(db.rows.length,0);
});
test("absent or mismatched schema prevents ingestion and start failure fails closed",async()=>{
 for(const opts of [{installed:false},{badSchema:true},{startFails:true}]){
  const db=fixture(opts);const outcome=await run(db,"fec",()=>assert.fail())({firmId:7});
  assert.equal(outcome.status,"history_unavailable");assert.equal(outcome.ingestion_attempted,false);assert.equal(db.rows.length,0);
 }
});
test("durable start precedes import and one scoped finish records a zero-insert success",async()=>{
 const db=fixture(), fn=run(db,"fec",async args=>{assert.equal(db.rows.length,1);assert.equal(db.rows[0].outcome,null);assert.equal(args.limit,500);return r(args.firmId)});
 const outcome=await fn({firmId:"7"});assert.equal(outcome.history_status,"recorded");assert.equal(db.rows[0].outcome.status,"no_source_rows");assert.equal(db.rows[0].outcome.counts.inserted,0);assert.equal(db.calls.filter(([sql])=>sql.includes("terminal receipt")).length,1);
});
test("thrown or malformed importer outcome never becomes fabricated zero progress",async()=>{
 for(const impl of [()=>{throw Error("private")},()=>r(8),()=>r(7,"no_source_rows",{scanned:1})]){
  const db=fixture();const out=await run(db,"fec",impl)({firmId:7});
  assert.equal(out.status,"ingestion_outcome_unconfirmed");assert.equal(db.rows[0].outcome.counts,null);assert.equal(db.rows[0].outcome.progress_confirmed,false);assert.ok(!JSON.stringify(db.rows).includes("private"));
 }
});
test("terminal write failure preserves known outcome without retrying ingestion",async()=>{
 const db=fixture({finishFails:true});let n=0;const out=await run(db,"fec",async()=>{n++;return r()})({firmId:7});
 assert.equal(n,1);assert.equal(out.status,"history_record_failed");assert.equal(out.ingestion_ok,true);assert.equal(out.automatic_retry_safe,false);assert.equal(db.rows[0].completed_at,null);
});
test("real news importer tracks per-feed attempts, deduped success, and sanitized source failure",async()=>{
 const db=fixture({duplicate:true});const fn=run(db,"news",createNewsImporter(db,async url=>{if(url===DEFAULT_FEEDS[0])throw Error("private");return {data:rss}}));
 const out=await fn({firmId:7,feeds:DEFAULT_FEEDS.slice(0,2)});
 assert.equal(out.status,"partial_failure");assert.equal(out.skipped,1);
 const saved=db.rows[0].outcome;assert.equal(saved.feeds[0].status,"source_failed");assert.equal(saved.feeds[1].status,"completed");
 assert.ok(saved.feeds.every(f=>f.started_at&&f.finished_at));assert.ok(!JSON.stringify(saved).includes("https:"));assert.ok(!JSON.stringify(saved).includes("private"));
});
test("news write failure stops later feeds; not-attempted is not a failure",async()=>{
 const db=fixture({signalWriteFails:true});let n=0;await run(db,"news",createNewsImporter(db,async()=>{n++;return {data:rss}}))({firmId:7});
 assert.equal(n,1);assert.equal(db.rows[0].outcome.feeds[0].status,"write_failed");assert.equal(db.rows[0].outcome.feeds[1].started_at,null);
 const report=await readHistory(db,7);assert.equal(report.sources[0].failed_attempts,1);assert.equal(report.sources[1].known_attempts,0);
});
test("FEC actual importer source unavailable differs from successful empty source",async()=>{
 for(const fecUnavailable of [false,true]){
  const db=fixture({fecUnavailable});await run(db,"fec",createFecImporter(db))({firmId:7});
  assert.equal(db.rows[0].outcome.source_rows,fecUnavailable?null:0);
  const report=await readHistory(db,7);assert.equal(report.sources[4].latest_status,fecUnavailable?"source_unavailable":"no_source_rows");
 }
});
test("tenant-scoped history, chronological failure and recovery and no synthetic prior data",async()=>{
 const db=fixture();assert.equal((await readHistory(db,7)).status,"no_history_yet");
 const fail=async({firmId})=>r(firmId,"source_unavailable",{ok:false,source_rows:undefined,unprocessed:undefined});
 await run(db,"fec",fail)({firmId:7});await run(db,"fec",fail)({firmId:7});await run(db)({firmId:8});
 let report=await readHistory(db,7);assert.equal(report.sources[4].consecutive_failures,2);assert.equal(report.inventory.fec.runs_in_window,2);assert.equal(report.sources[4].last_success_at,null);
 await run(db)({firmId:7});report=await readHistory(db,7);assert.equal(report.sources[4].recovery_events_in_window,1);assert.equal(report.sources[4].consecutive_failures,0);assert.ok(report.sources[4].last_success_at);
 assert.deepEqual(db.calls.filter(([sql])=>sql.includes("scoped run history")).at(-1)[1],[7,"fec",101]);assert.equal(db.released,false);
});
test("unconfirmed latest run is not interpreted as success or failure",async()=>{
 const db=fixture({finishFails:true});await run(db)({firmId:7});const report=await readHistory(db,7);
 assert.equal(report.inventory.fec.running_or_interrupted,1);assert.equal(report.sources[4].consecutive_failures,null);assert.equal(report.sources[4].successful_attempts,0);
});
test("history audit rejects corrupt count and wrong read-only state and releases",async()=>{
 const db=fixture();await run(db)({firmId:7});db.rows[0].outcome.counts.scanned=5;
 await assert.rejects(readHistory(db,7));assert.equal(db.released,false);
 const unsafe=fixture({badRead:true});await assert.rejects(readHistory(unsafe,7));assert.equal(unsafe.calls.some(([sql])=>sql.includes("scoped run history")),false);
});
test("migration preview and verify are read-only; exact plan applies additive schema only",async()=>{
 const db=fixture({installed:false});const plan=await migrateHistory(db,{mode:"preview"});
 assert.equal(plan.status,"history_schema_plan_ready");assert.equal(plan.schema_changes,0);assert.equal(db.installed,false);
 const apply=await migrateHistory(db,{mode:"apply",expectedPlan:plan.plan_sha256});
 assert.equal(apply.status,"history_schema_committed");assert.equal(db.installed,true);assert.equal(db.rows.length,0);
 const verified=await migrateHistory(db,{mode:"verify"});assert.equal(verified.status,"history_schema_verified_read_only");assert.equal(verified.schema_changes,0);assert.equal(verified.read_only_transaction_confirmed,true);
});
test("changed plan, preflight index drift and relation conflict never issue DDL",async()=>{
 for(const opts of [{},{badBaseline:true},{badIndex:true},{conflictingIndex:true}]){
  const db=fixture({installed:false,...opts});const o=await migrateHistory(db,{mode:"apply",expectedPlan:"0".repeat(64)});
  assert.equal(o.ok,false);assert.equal(db.calls.some(([sql])=>sql.startsWith("CREATE")),false);
 }
});
test("failed index creation rolls back and commit failure is uncertain",async()=>{
 for(const opts of [{ddlFails:true},{commitFails:true}]){
  const db=fixture({installed:false,...opts});const p=await migrateHistory(db,{mode:"preview"});const out=await migrateHistory(db,{mode:"apply",expectedPlan:p.plan_sha256});
  assert.equal(out.ok,false);assert.equal(db.installed,false);assert.equal(out.commit_outcome_uncertain,!!opts.commitFails);assert.equal(out.schema_changes,opts.commitFails?null:0);
 }
});
test("history bounds to 100 recent per kind with explicit truncation",async()=>{
 const db=fixture();for(let i=0;i<102;i++)await run(db)({firmId:7});
 const out=await readHistory(db,7);assert.equal(out.inventory.fec.runs_in_window,100);assert.equal(out.inventory.fec.history_truncated,true);
});
test("NI22 validation rejects unauthorized feed or contradictory per-feed progress",()=>{
 const req=normalizeRequest("news",{firmId:7,feeds:[DEFAULT_FEEDS[0]],limitPerFeed:2});
 const out={firm_id:7,ok:true,status:"no_source_items",...c(),feeds_requested:1,feeds_completed:1,feeds_failed:0,feeds_not_attempted:0,feed_results:[{feed:DEFAULT_FEEDS[1],status:"no_source_items",started_at:t,finished_at:t,...c()}]};
 assert.throws(()=>sanitizeOutcome(out,req));out.feed_results[0].feed=DEFAULT_FEEDS[0];out.feed_results[0].started_at=null;assert.throws(()=>sanitizeOutcome(out,req));
});
test("actual RSS failure categories are bounded and no transport secrets persist",async()=>{
 const db=fixture();let i=0;
 await run(db,"news",createNewsImporter(db,async()=>{
  switch(i++){case 0:throw Object.assign(Error("secret"),{response:{status:429}});case 1:throw Object.assign(Error("secret"),{code:"ECONNABORTED"});case 2:return {status:200,data:"not rss"};default:return {status:503,data:"secret"};}
 }))({firmId:7});
 const saved=db.rows[0].outcome.feeds;
 assert.deepEqual(saved.map(f=>f.failure_code),["rate_limited","timeout","rss_rejected","http_failed"]);
 assert.deepEqual(saved.map(f=>f.http_status),[429,null,200,503]);
 assert.ok(!JSON.stringify(saved).includes("secret"));
 const report=await readHistory(db,7);assert.equal(report.sources[0].last_failure_code,"rate_limited");assert.equal(report.sources[0].last_failure_http_status,429);
});
