import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {evaluate,planTransitions,monitorAlerts,parseArgs,parsePolicy,explicitFirm,DEFAULT_POLICY,MAX_ALERTS} from "../services/politicalSignalAlertMonitor.mjs";
import {COLUMNS,CONSTRAINTS,DDL,migrateAlerts} from "../services/politicalSignalAlertSchema.mjs";
import {COLUMNS as HC,CONSTRAINTS as HK,CREATE_INDEX_SQL as HI} from "../services/politicalSignalHistorySchema.mjs";
import {INDEX_PREDICATE} from "../services/politicalSignalIntegrity.mjs";
import {FEED_IDS,validateInventory,validateFeeds} from "../services/politicalSignalReliability.mjs";
import {historyReport} from "../services/politicalSignalIngestionHistory.mjs";
const now="2026-12-29T12:00:00.000Z",recent="2026-12-29T11:00:00.000Z",before="2026-12-29T10:00:00.000Z",old="2026-12-20T10:00:00.000Z";
const ids=[...FEED_IDS,"fec_candidate_records"];
const countFields={total:20,news:12,non_news:8,fec_or_fundraising:8,source_groups:8,news_source_groups:7,missing_source_label:0,news_missing_link:0,news_missing_publication_metadata:0,news_unclassified:0,news_missing_key:0,non_string_keys:0,whitespace_keys:0,oversized_keys:0,duplicate_key_groups:0,duplicate_key_extra_rows:0,duplicate_news_url_groups:0,duplicate_news_url_extra_rows:0,news_without_feed_tag:0,news_other_feed_tag:0,news_approved_feed_tag:12,missing_or_invalid_recorded_time:0,future_recorded_time:0,missing_or_invalid_observed_time:0,future_observed_time:0,news_recorded_72h:8,news_recorded_7d:10,fec_recorded_7d:0};
const snapshot=(patch={},indexValid=true)=>{
 const inventory=validateInventory({...countFields,...patch});return {inventory,feedInventory:validateFeeds(FEED_IDS.map((_,i)=>({position:i+1,stored_records:"3",recorded_72h:"2"})),inventory),indexValid};
};
const group=(patch={})=>({runs_in_window:1,history_truncated:false,running_or_interrupted:0,unconfirmed_terminal_runs:0,successful_runs:1,failed_runs:0,...patch});
const source=(id,i)=>({source_id:id,known_attempts:1,successful_attempts:1,failed_attempts:0,unconfirmed_runs:0,latest_status:i===4?"import_complete":"completed",latest_attempt_completed_at:recent,last_success_at:recent,last_failure_at:null,consecutive_failures:0,failure_streak_lower_bound:false,recovery_events_in_window:0});
function history(){return {ok:true,schema:"ni22-ingestion-history-v1",status:"history_read_complete",inventory:{news:group(),fec:group()},sources:ids.map(source)}}
function failing(h=history(),n=1,i=0){h.sources[i]={...h.sources[i],known_attempts:n+1,successful_attempts:1,failed_attempts:n,latest_status:i===4?"source_unavailable":"source_failed",last_success_at:before,last_failure_at:recent,latest_attempt_completed_at:recent,consecutive_failures:n};return h}
const assessment=(h=history(),probes=null,s=snapshot(),p=DEFAULT_POLICY,t=now)=>evaluate(s,h,probes,p,t);
const condition=(a,key)=>a.conditions.find(c=>c.alert_key===key);
const probe=(status="recent_sample")=>FEED_IDS.map(feed_id=>({feed_id,status}));
const key="INGESTION_ATTEMPT_FAILED:national_elections";
const staleKey="RSS_SAMPLE_STALE:campaign_finance";
const result=rows=>({rows});
function fixture(options={}){
 let installed=options.installed??true,pendingDDL=false,readOnly=false,isolation="repeatable read",released=null,staged=null,clock=Date.parse(now);
 const rows=[],calls=[];
 const db={rows,calls,get installed(){return installed},get released(){return released},
 async connect(){return db},release(destroy){released=destroy},
 async query(sql,args=[]){
  calls.push([sql,args]);
  if(/^BEGIN/.test(sql)){readOnly=sql.endsWith("READ ONLY");isolation=sql.includes("REPEATABLE READ")?"repeatable read":"read committed";staged=structuredClone(rows);return result([])}
  if(/^SET LOCAL/.test(sql))return result([]);
  if(sql.includes("current_setting('transaction_read_only')"))return result([{read_only:options.badRead?"off":readOnly?"on":"off",isolation,row_security:"off"}]);
  if(sql.includes("NI23 migration preflight"))return result([{db_name:"fixture",db_user:"operator",server_address:"local_socket",server_port:0,firm_oid:"1",signal_oid:"2",history_oid:"3",alert_exists:installed,pk_exists:installed||!!options.conflict}]);
  if(sql.includes("NI23 alert relation"))return result(installed||pendingDDL?[{valid:!options.badSchema}]:[]);
  if(sql.includes("NI23 alert columns"))return result(COLUMNS.map(([name,type,required])=>({name,type,required,unexpected_default:false})));
  if(sql.includes("NI23 alert constraints"))return result(CONSTRAINTS.map(([name,type,definition])=>({name,type,definition,validated:true,deferrable:false})));
  if(sql.includes("NI23 alert primary index"))return result([{valid:true,first_key:"firm_id",second_key:"alert_key"}]);
  if(sql.includes("NI22 history relation"))return result(options.badHistory?[]:[{valid:true}]);
  if(sql.includes("NI22 history columns"))return result(HC.map(([name,type,required])=>({name,type,required,unexpected_default:false})));
  if(sql.includes("NI22 history constraints"))return result(HK.map(([name,type,definition])=>({name,type,definition,validated:true,deferrable:false})));
  if(sql.includes("NI22 history index"))return result([{valid:true,definition:HI}]);
  if(sql.includes("pg_get_expr(i.indpred"))return result([{valid:!options.badIndex,amname:"btree",first_key:"firm_id",second_key:"(metadata ->> 'dedupe_key'::text)",predicate:INDEX_PREDICATE}]);
  if(sql===DDL){assert.equal(readOnly,false);if(options.ddlFails)throw Error("secret");pendingDDL=true;return result([])}
  if(sql==="COMMIT"){if(options.commitFails)throw Error("secret");installed=installed||pendingDDL;pendingDDL=false;rows.splice(0,rows.length,...staged);staged=null;return result([])}
  if(sql==="ROLLBACK"){pendingDDL=false;staged=null;if(options.rollbackFails)throw Error("secret");return result([])}
  if(sql.includes("pg_try_advisory_xact_lock")){assert.equal(readOnly,false);assert.equal(args[0],230023);return result([{locked:!options.lockBusy}])}
  if(sql.startsWith("SELECT id FROM public.firms"))return result([7,8].includes(args[0])?[{id:args[0]}]:[]);
  if(sql==="SELECT clock_timestamp() AS as_of")return result([{as_of:new Date(clock+=1000)}]);
  if(sql.includes("NI23 scoped alerts")){assert.equal(args[1],MAX_ALERTS+1);return result(staged.filter(r=>r.firm_id===args[0]));}
  if(sql.includes("NI23 open alert")||sql.includes("NI23 update alert")){
   assert.equal(readOnly,false);if(options.writeFails)throw Error("secret");
   const [firm_id,alert_key,state,severity,reason,activation_count,first_detected_at,last_observed_at,last_changed_at]=args;
   const row={firm_id,alert_key,state,severity,reason,activation_count,first_detected_at,last_observed_at,last_changed_at};
   const idx=staged.findIndex(r=>r.firm_id===firm_id&&r.alert_key===alert_key);
   if(sql.includes("NI23 open alert")){assert.equal(idx,-1);staged.push(row)}else{assert.ok(idx>=0);staged[idx]=row}
   return result([{alert_key}]);
  }
  throw Error("unexpected SQL "+sql);
 }};
 return db;
}
const readers=(h=history(),s=snapshot(),p=probe())=>({
 async readInventory(db,firm){assert.ok([7,8].includes(firm));return s},
 async readHistory(db,firm){assert.ok([7,8].includes(firm));return h},
 async probeFeeds(fn){assert.equal(typeof fn,"function");return p}
});
const monitor=(db,mode="record",h=history(),opts={})=>monitorAlerts(db,{mode,firmId:7,...opts},readers(h));
test("strict mode and threshold limits; preview loads no database or provider",()=>{
 assert.deepEqual(parseArgs(["--record","--probe-feeds","--fail-on-critical"]),{mode:"record",probe:true,failOnCritical:true});
 for(const args of [[],["--preview","--probe-feeds"],["--audit","--url=x"],["--record","--record"],["--apply"]])assert.throws(()=>parseArgs(args));
 for(const id of [0,"",undefined,"7 OR 1=1",true])assert.throws(()=>explicitFirm(id));
 for(const env of [{NI23_FAILURE_THRESHOLD:1},{NI23_FAILURE_THRESHOLD:21},{NI23_SUCCESS_MAX_AGE_HOURS:721},{NI23_SUCCESS_MAX_AGE_HOURS:"3.5"}])assert.throws(()=>parsePolicy(env));
 const cli=fileURLToPath(new URL("../scripts/monitorPoliticalSignalAlertsNI23.mjs",import.meta.url));
 const p=spawnSync(process.execPath,[cli,"--preview"],{encoding:"utf8",env:{...process.env,DATABASE_URL:"invalid"}});
 assert.equal(p.status,0);assert.equal(JSON.parse(p.stdout).database_connections,0);
});
test("healthy read-only observations do not imply availability probes; inventory issue is distinct",()=>{
 const a=assessment(history(),null,snapshot({news_missing_link:2},false));
 assert.equal(condition(a,"DEDUPE_INDEX_MISSING_OR_INVALID:firm").severity,"critical");
 assert.equal(condition(a,"NEWS_MISSING_LINK:firm").observed,true);
 assert.equal(condition(a,staleKey).observed,null);
 assert.equal(condition(a,key).observed,false);
});
test("individual failure warns, threshold raises severity without new key; configurable bounds",()=>{
 assert.equal(condition(assessment(failing()),key).severity,"warning");
 assert.equal(condition(assessment(failing(history(),3)),key).severity,"critical");
 assert.equal(condition(assessment(failing(history(),3),null,snapshot(),{...DEFAULT_POLICY,consecutive_failures_critical:5}),key).severity,"warning");
});
test("explicit no-history, unknown and stale confirmed success remain distinct",()=>{
 const h=history();h.sources[0]={...h.sources[0],known_attempts:0,successful_attempts:0,latest_status:"no_history",latest_attempt_completed_at:null,last_success_at:null,consecutive_failures:null};
 h.sources[1]={...h.sources[1],last_success_at:old,latest_attempt_completed_at:old};
 const a=assessment(h);
 assert.equal(condition(a,"NO_INGESTION_HISTORY_IN_WINDOW:national_elections").observed,true);
 assert.equal(condition(a,key).observed,null);
 assert.equal(condition(a,"NO_RECENT_CONFIRMED_INGESTION_SUCCESS:senate_races").observed,true);
});
test("actual NI22 empty report yields five no-history warnings, not five failures",()=>{
 const h=historyReport({news:{runs:[],truncated:false},fec:{runs:[],truncated:false}});const a=assessment(h);
 assert.equal(a.conditions.filter(c=>c.observed===true&&c.alert_key.startsWith("NO_INGESTION_HISTORY")).length,5);
 assert.equal(a.conditions.filter(c=>c.observed===true&&c.alert_key.startsWith("INGESTION_ATTEMPT_FAILED")).length,0);
});
test("probe statuses separate transport, stale sample, inconclusive sample, and all failure",()=>{
 let p=probe();p[0].status="timeout";p[1].status="empty_feed";p[3].status="stale_sample";
 let a=assessment(history(),p);
 assert.equal(condition(a,"RSS_PROBE_FAILURE:national_elections").reason,"timeout");
 assert.equal(condition(a,"RSS_SAMPLE_INCONCLUSIVE:senate_races").observed,true);
 assert.equal(condition(a,staleKey).observed,true);
 assert.equal(condition(a,"RSS_SAMPLE_STALE:national_elections").observed,null);
 assert.equal(condition(a,"ALL_RSS_PROBES_FAILED:firm").observed,false);
 a=assessment(history(),probe("rate_limited"));assert.equal(condition(a,"ALL_RSS_PROBES_FAILED:firm").severity,"critical");
});
test("lifecycle opens, refreshes, escalates, resolves, reopens without duplicate rows",()=>{
 let p=planTransitions([],assessment(failing()),7);
 assert.equal(p.changes.filter(c=>c.action==="opened").length,1);
 assert.equal(p.rows[0].activation_count,1);
 p=planTransitions(p.rows,assessment(failing()),7);assert.equal(p.changes[0].action,"refreshed");assert.equal(p.rows.length,1);
 p=planTransitions(p.rows,assessment(failing(history(),3)),7);assert.equal(p.changes[0].action,"updated");assert.equal(p.rows[0].severity,"critical");
 p=planTransitions(p.rows,assessment(),7);assert.equal(p.changes[0].action,"resolved");assert.equal(p.rows[0].state,"resolved");
 p=planTransitions(p.rows,assessment(failing()),7);assert.equal(p.changes[0].action,"reopened");assert.equal(p.rows[0].activation_count,2);assert.equal(p.rows.length,1);
});
test("missing probe and inconclusive sample retain a previously active stale alert",()=>{
 let p=probe();p[3].status="stale_sample";const open=planTransitions([],assessment(history(),p),7);
 for(const next of [null,probe("timeout"),probe("date_unavailable")]){
  const a=planTransitions(open.rows,assessment(history(),next),7);
  assert.equal(a.rows.find(r=>r.alert_key===staleKey).state,"active");assert.ok(a.unknownActive.includes(staleKey));
 }
 const clear=planTransitions(open.rows,assessment(history(),probe()),7);assert.equal(clear.rows.find(r=>r.alert_key===staleKey).state,"resolved");
});
test("unknown or overlapping outcomes do not clear prior failure; truncated open history retains alert",()=>{
 const open=planTransitions([],assessment(failing()),7);
 const h=failing();h.sources[0].latest_status="execution_unconfirmed";h.sources[0].unconfirmed_runs=1;h.sources[0].consecutive_failures=null;
 const p=planTransitions(open.rows,assessment(h),7);assert.ok(p.unknownActive.includes(key));
 const hh=history();hh.inventory.news=group({runs_in_window:2,running_or_interrupted:1});
 const active=planTransitions([],assessment(hh),7);
 const trunc=history();trunc.inventory.news=group({history_truncated:true});
 const still=planTransitions(active.rows,assessment(trunc),7);assert.ok(still.unknownActive.includes("RUNNING_OR_INTERRUPTED:news"));
});
test("corrupt stored key, tenant, date or outcome fail closed",()=>{
 const p=planTransitions([],assessment(failing()),7);
 for(const row of [{...p.rows[0],firm_id:8},{...p.rows[0],reason:"private"},{...p.rows[0],last_observed_at:"bad"},{...p.rows[0],last_observed_at:"2027-01-01T10:00:00.000Z"}])assert.throws(()=>planTransitions([row],assessment(),7));
 const h=history();h.sources[0].last_success_at="2027-01-01T10:00:00.000Z";assert.throws(()=>assessment(h));
});
test("audit projects updates with zero database writes and no writer lock",async()=>{
 const db=fixture();const out=await monitor(db,"audit",failing());
 assert.equal(out.status,"alert_audit_complete");assert.equal(out.database_writes,0);assert.equal(out.projected_state.warning,1);assert.equal(out.stored_state.active,0);assert.equal(db.rows.length,0);
 assert.equal(db.calls.some(([sql])=>sql.includes("pg_try_advisory")||sql.startsWith("/* NI23 open alert")),false);assert.equal(db.released,false);
});
test("record mode writes only alert rows under scoped lock; another firm is isolated",async()=>{
 const db=fixture();let out=await monitor(db,"record",failing());assert.equal(out.status,"alerts_recorded");assert.equal(out.transitions.opened,1);assert.equal(db.rows.length,1);
 out=await monitor(db,"record",failing());assert.equal(out.transitions.refreshed,1);assert.equal(db.rows.length,1);
 out=await monitorAlerts(db,{mode:"record",firmId:8},readers(failing()));assert.equal(out.transitions.opened,1);assert.equal(db.rows.length,2);
 out=await monitor(db);assert.equal(out.transitions.resolved,1);assert.equal(db.rows.filter(r=>r.firm_id===8)[0].state,"active");
 assert.ok(db.calls.filter(([sql])=>sql.includes("pg_try_advisory")).every(([,args])=>[7,8].includes(args[1])));
 assert.ok(db.calls.filter(([sql])=>sql.includes("scoped alerts")).every(([sql])=>sql.includes("WHERE firm_id=$1")));
});
test("critical exit is opt-in after successful persistence",async()=>{
 for(const failOnCritical of [false,true]){
  const db=fixture();const out=await monitor(db,"record",failing(history(),3),{failOnCritical});
  assert.equal(out.ok,true);assert.equal(out.health,"critical");assert.equal(out.exit_code,failOnCritical?2:0);assert.equal(db.rows.length,1);
 }
});
test("invalid firm, absent schema, lock busy, read mismatch prevent record writes and probes",async()=>{
 for(const options of [{badSchema:true},{badHistory:true},{lockBusy:true},{badRead:true}]){
  const db=fixture(options);const out=await monitorAlerts(db,{mode:"record",firmId:7,probe:true,fetchFeed:()=>assert.fail()}, {readInventory:()=>assert.fail(),readHistory:()=>assert.fail(),probeFeeds:()=>assert.fail()});
  assert.equal(out.ok,false);assert.equal(db.rows.length,0);assert.equal(out.provider_requests,0);
 }
 const db=fixture();await assert.rejects(()=>monitorAlerts(db,{mode:"record",firmId:0}));assert.equal(db.calls.length,0);
});
test("failure and commit uncertainty sanitize errors and do not retry",async()=>{
 for(const options of [{writeFails:true},{commitFails:true}]){
  const db=fixture(options);const out=await monitor(db,"record",failing());assert.equal(out.ok,false);assert.equal(out.commit_outcome_uncertain,!!options.commitFails);assert.equal(out.alert_records_written,options.commitFails?null:0);assert.ok(!JSON.stringify(out).includes("secret"));assert.equal(db.rows.length,0);
 }
});
test("observation failure cannot resolve existing alerts or persist an invented success",async()=>{
 const db=fixture();await monitor(db,"record",failing());
 const out=await monitorAlerts(db,{firmId:7,mode:"record"},{readInventory:()=>snapshot(),readHistory:()=>{throw Error("private")}});
 assert.equal(out.ok,false);assert.equal(db.rows[0].state,"active");assert.equal(out.alert_records_written,0);
});
test("migration preview read only, exact plan additive, verify installed schema",async()=>{
 const db=fixture({installed:false});const plan=await migrateAlerts(db,{mode:"preview"});
 assert.equal(plan.status,"alert_schema_plan_ready");assert.equal(plan.schema_changes,0);assert.equal(db.installed,false);
 const applied=await migrateAlerts(db,{mode:"apply",expectedPlan:plan.plan_sha256});assert.equal(applied.status,"alert_schema_committed");assert.equal(applied.schema_changes,1);assert.equal(db.installed,true);assert.equal(db.rows.length,0);
 const verify=await migrateAlerts(db,{mode:"verify"});assert.equal(verify.status,"alert_schema_verified_read_only");
});
test("migration refuses drift or wrong plan, failed creation rolls back, commit uncertainty reported",async()=>{
 for(const options of [{badIndex:true},{badHistory:true},{conflict:true},{}]){
  const db=fixture({installed:false,...options});const r=await migrateAlerts(db,{mode:"apply",expectedPlan:"0".repeat(64)});
  assert.equal(r.ok,false);assert.ok(!db.calls.some(([sql])=>sql===DDL));
 }
 for(const options of [{ddlFails:true},{commitFails:true}]){
  const db=fixture({installed:false,...options});const plan=await migrateAlerts(db,{mode:"preview"});const r=await migrateAlerts(db,{mode:"apply",expectedPlan:plan.plan_sha256});
  assert.equal(r.ok,false);assert.equal(r.commit_outcome_uncertain,!!options.commitFails);assert.equal(db.installed,false);
 }
});
test("real NI21 and NI22 readers each receive a separate verified read-only lease",async()=>{
 const writer=fixture(),leases=[],released=[];let n=0;
 const pool={async connect(){
  const which=n++;leases.push(which);
  if(which===0)return writer;
  let ro=false;
  return {async query(sql,args){
   if(sql.startsWith("BEGIN")){assert.equal(sql,"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");ro=true;return result([])}
   if(sql.startsWith("SET LOCAL")||sql==="ROLLBACK")return result([]);
   assert.equal(ro,true);assert.doesNotMatch(sql,/^\s*(?:UPDATE|INSERT|DELETE|CREATE|ALTER)/i);
   if(sql.includes("current_setting('transaction_read_only')"))return result([{read_only:"on",isolation:"repeatable read",timezone:"UTC",row_security:"off"}]);
   if(sql.includes("NI21 schema"))return result([{valid:true}]);
   if(sql.startsWith("SELECT id FROM public.firms")){assert.deepEqual(args,[7]);return result([{id:7}])}
   if(sql.includes("pg_get_expr(i.indpred"))return result([{valid:true,amname:"btree",first_key:"firm_id",second_key:"(metadata ->> 'dedupe_key'::text)",predicate:INDEX_PREDICATE}]);
   if(sql.includes("NI21 inventory")){assert.equal(args[0],7);return result([countFields])}
   if(sql.includes("NI21 feed inventory")){assert.equal(args[0],7);return result(FEED_IDS.map((_,i)=>({position:i+1,stored_records:"3",recorded_72h:"2"})))}
   if(sql.includes("NI22 history relation"))return result([{valid:true}]);
   if(sql.includes("NI22 history columns"))return result(HC.map(([name,type,required])=>({name,type,required,unexpected_default:false})));
   if(sql.includes("NI22 history constraints"))return result(HK.map(([name,type,definition])=>({name,type,definition,validated:true,deferrable:false})));
   if(sql.includes("NI22 history index"))return result([{valid:true,definition:HI}]);
   if(sql.includes("NI22 scoped run history")){assert.equal(args[0],7);return result([])}
   assert.fail("unexpected read "+sql);
  },release(discard){released.push([which,discard])}};
 }};
 const out=await monitorAlerts(pool,{mode:"record",firmId:7});
 assert.equal(out.ok,true);assert.equal(out.transitions.opened,5);assert.deepEqual(leases,[0,1,2]);assert.deepEqual(released,[[1,false],[2,false]]);
 assert.equal(writer.rows.length,5);assert.equal(out.observations.ingestion_sources.length,5);assert.equal(out.observations.probe_sources,null);
});
test("reports retain bounded evidence, not raw provider URLs or private errors",async()=>{
 const db=fixture(),p=probe();p[0]={...p[0],status:"timeout",url:"https://secret.invalid",raw:"private",http_status:null};
 const out=await monitorAlerts(db,{mode:"audit",firmId:7,probe:true,fetchFeed:()=>assert.fail()},readers(history(),snapshot(),p));
 assert.equal(out.ok,true);assert.equal(out.provider_requests,4);assert.equal(out.database_writes,0);
 assert.equal(out.observations.probe_sources[0].status,"timeout");
 assert.ok(!JSON.stringify(out).includes("secret.invalid"));assert.ok(!JSON.stringify(out).includes("private"));
});
