import test from "node:test";
import assert from "node:assert/strict";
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
function history(){return {ok:true,read_only_transaction_confirmed:true,database_writes:0,run_window_per_kind:100,schema:"ni22-ingestion-history-v1",status:"history_read_complete",inventory:{news:group(),fec:group()},sources:ids.map(source)}}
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
import {readReliabilityDashboard,createReliabilityDashboardHandler} from "../services/politicalSignalReliabilityDashboard.mjs";
import {validateReliabilityDashboard} from "../services/politicalSignalReliabilityDashboardContract.mjs";
import fs from "node:fs";
const read=(db,h=history(),s=snapshot(),firmId=7)=>readReliabilityDashboard(db,firmId,{policy:DEFAULT_POLICY,inventoryReader:async(_,firm)=>{assert.equal(firm,firmId);return s;},historyReader:async(_,firm)=>{assert.equal(firm,firmId);return h;}});
const allowed=()=>({user:{firm_id:7,role:"admin"},entitlements:{entitlements:["political_signals","narrative_intelligence"]},query:{}});
function response(){return {headers:{},code:200,set(k,v){this.headers[k]=v;return this},status(v){this.code=v;return this},json(v){this.body=v;return this}};}
test("actual NI23 audit engine returns inventory, bounded run history and unrecorded current conditions; never writes or probes",async()=>{
 const db=fixture(),h=history(),s=snapshot({news_missing_link:2});
 const d=await read(db,h,s);
 assert.equal(d.health,"warning");assert.equal(d.stored_state.active,0);assert.equal(d.projected_state.active,1);
 assert.equal(d.inventory.total,20);assert.equal(d.runs.news.successful_runs,1);assert.equal(d.source_probes_performed,false);
 assert.equal(d.unknown_conditions.length,13);assert.equal(d.active_conditions[0].alert_key,"NEWS_MISSING_LINK:firm");
 assert.ok(db.calls.every(([sql])=>!/(?:^INSERT|^UPDATE|^CREATE|^COMMIT|advisory_xact_lock|FOR UPDATE)/i.test(sql.trim())));
 assert.ok(db.calls.some(([sql,args])=>sql.includes("NI23 scoped alerts")&&args[0]===7));
 assert.equal(db.rows.length,0);assert.equal(db.released,false);
});
test("stored active alert and current clearing remain distinct; foreign tenant is withheld",async()=>{
 const db=fixture();await monitorAlerts(db,{mode:"record",firmId:7,policy:DEFAULT_POLICY},readers(history(),snapshot({news_missing_link:2})));
 const d=await read(db);assert.equal(d.stored_state.active,1);assert.equal(d.projected_state.active,0);assert.equal(d.projected_state.resolved,1);assert.equal(d.alerts[0].state,"active");
 const other=await read(db,history(),snapshot(),8);assert.equal(other.alerts.length,0);assert.equal(db.rows.length,1);
 assert.ok(!JSON.stringify(d).includes("firm_id"));
});
test("probe-dependent stored warning stays unknown and projected active without requesting network",async()=>{
 const db=fixture();const p=probe();p[3].status="stale_sample";
 const recorded=await monitorAlerts(db,{mode:"record",firmId:7,probe:true,fetchFeed:()=>{},policy:DEFAULT_POLICY},readers(history(),snapshot(),p));
 assert.equal(recorded.ok,true);
 const d=await read(db);assert.ok(d.retained_active_unobserved.includes(staleKey));assert.equal(d.stored_state.active,1);assert.equal(d.projected_state.active,1);assert.equal(d.source_probes_performed,false);
});
test("schema drift, read errors and malformed monitor payloads fail closed",async()=>{
 for(const opt of [{badSchema:true},{badHistory:true},{badRead:true},{rollbackFails:true}])await assert.rejects(()=>read(fixture(opt)));
 await assert.rejects(()=>readReliabilityDashboard({},7,{monitor:async()=>({ok:true,mode:"record"})}));
});
test("handler refuses missing auth, roles, either entitlement, missing firm, query and body before audit",async()=>{
 let called=0;const handler=createReliabilityDashboardHandler({},async()=>{called++;return {}});
 const cases=[[{},401],[{...allowed(),user:{firm_id:7,role:"analyst"}},403],[{...allowed(),entitlements:{entitlements:["political_signals"]}},403],[{...allowed(),entitlements:{entitlements:["narrative_intelligence"]}},403],[{...allowed(),user:{role:"admin"}},403],[{...allowed(),query:{firm_id:"8"}},400],[{...allowed(),body:{probe:true}},400]];
 for(const [req,status] of cases){const res=response();await handler(req,res);assert.equal(res.code,status);assert.equal(res.headers["Cache-Control"],"private, no-store");}
 assert.equal(called,0);
});
test("handler takes only current database-backed firm scope and rejects overlapping reads; releases after error",async()=>{
 let finish,seen=[];const handler=createReliabilityDashboardHandler({},async(_,firm)=>{seen.push(firm);await new Promise(r=>finish=r);throw Error("private connection secret");});
 const res=response(),p=handler(allowed(),res);
 const other=response();await handler({...allowed(),user:{firm_id:8,role:"admin"}},other);assert.equal(other.code,429);
 finish();await p;assert.equal(res.code,503);assert.ok(!JSON.stringify(res.body).includes("secret"));assert.deepEqual(seen,[7]);
 const again=response(),q=handler({...allowed(),user:{firm_id:8,role:"admin"}},again);finish();await q;assert.deepEqual(seen,[7,8]);
});
test("actual route preserves the existing route, with auth, firm admin and both entitlements",()=>{
 const code=fs.readFileSync(new URL("../routes/livePoliticalSignals.routes.js",import.meta.url),"utf8");
 assert.match(code,/router\.get\("\/reliability", requireAuth, requireFirmAdministrator, requireEntitlement\("political_signals"\), requireEntitlement\("narrative_intelligence"\), createReliabilityDashboardHandler\(pool\)\)/);
 assert.match(code,/router\.get\("\/directory", requireAuth, requireEntitlement\("political_signals"\), createSignalDirectoryHandler\(pool, "all"\)\)/);
});
test("strict payload contract rejects inconsistent counts and unknown conditions",async()=>{
 const d=await read(fixture());
 for(const mutate of [v=>v.stored_state.active++,v=>v.inventory.news++,v=>v.sources[0].source_id="other",v=>v.runs.fec.failed_runs++,v=>v.unknown_conditions.push(v.unknown_conditions[0]),v=>v.source_probes_performed=true,v=>v.active_conditions.push({alert_key:v.unknown_conditions[0],severity:"warning",reason:"unknown"}),v=>v.as_of="bad"]){const copy=structuredClone(d);mutate(copy);assert.throws(()=>validateReliabilityDashboard(copy));}
});
test("NI21 age-condition codes containing digits are accepted by the contract",async()=>{
 const inventory=validateInventory({...countFields,news_recorded_72h:0});
 const s={inventory,feedInventory:validateFeeds(FEED_IDS.map((_,i)=>({position:i+1,stored_records:"3",recorded_72h:"0"})),inventory),indexValid:true};
 const d=await read(fixture(),history(),s);
 assert.ok(d.active_conditions.some(x=>x.alert_key==="NO_NEWS_RECORDED_WITHIN_72H:firm"));
});
test("PostgreSQL Date-valued active and resolved alert timestamps serialize to canonical ISO without modifying stored rows",async()=>{
 const db=fixture();
 const first=await monitorAlerts(db,{mode:"record",firmId:7,policy:DEFAULT_POLICY},readers(history(),snapshot({news_missing_link:2})));
 assert.equal(first.ok,true);
 const second=await monitorAlerts(db,{mode:"record",firmId:7,policy:DEFAULT_POLICY},readers(history(),snapshot({news_missing_key:2})));
 assert.equal(second.ok,true);assert.equal(db.rows.length,2);
 const dateFields=["first_detected_at","last_observed_at","last_changed_at"];
 for(const r of db.rows)for(const k of dateFields)r[k]=new Date(r[k]);
 const saved=structuredClone(db.rows);
 const callsBefore=db.calls.length;
 const d=await read(db,history(),snapshot({news_missing_key:2}));
 assert.equal(d.stored_state.active,1);assert.equal(d.stored_state.resolved,1);
 assert.equal(d.projected_state.active,1);assert.equal(d.projected_state.resolved,1);
 for(const r of d.alerts){
  const original=saved.find(x=>x.alert_key===r.alert_key);
  for(const k of dateFields)assert.equal(r[k],original[k].toISOString());
 }
 assert.deepEqual(db.rows,saved);
 assert.ok(db.calls.slice(callsBefore).every(([sql])=>!/(?:^INSERT|^UPDATE|^CREATE|^COMMIT|advisory_xact_lock|FOR UPDATE)/i.test(sql.trim())));
 assert.equal(validateReliabilityDashboard(JSON.parse(JSON.stringify(d))).stored_state.active,1);
});
test("normalization is limited to actual Date objects; invalid, numeric, noncanonical or unordered times fail closed",async()=>{
 const db=fixture();
 const s=snapshot({news_missing_link:2}),h=history();
 await monitorAlerts(db,{mode:"record",firmId:7,policy:DEFAULT_POLICY},readers(h,s));
 const mutate=async(value,key="first_detected_at")=>readReliabilityDashboard(db,7,{policy:DEFAULT_POLICY,inventoryReader:async()=>s,historyReader:async()=>h,monitor:async(...args)=>{
  const result=await monitorAlerts(...args);assert.equal(result.ok,true);
  result.alerts[0][key]=value;return result;
 }});
 for(const v of [new Date(NaN),0,"2026-12-29T12:00:00Z",null])await assert.rejects(()=>mutate(v),/NI24_INVALID_DASHBOARD/);
 await assert.rejects(()=>mutate(new Date("2099-01-01T00:00:00.000Z")),/NI24_INVALID_DASHBOARD/);
});
