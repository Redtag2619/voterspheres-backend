// NI.2.6: one firm, one coordinated run, aggregate operational logging only.
// No signal imports, repairs, provider retries, schema changes or notification deliveries.
import {randomUUID} from "node:crypto";
import {positiveFirmId,assertFirmExists,INDEX_NAME} from "./politicalSignalIntegrity.mjs";
import {readInventory,validateInventory,probeFeeds,FEED_IDS} from "./politicalSignalReliability.mjs";
import {DEFAULT_FEEDS} from "./politicalSignalNewsCore.mjs";
import {readHistory} from "./politicalSignalIngestionHistory.mjs";
import {monitorAlerts,parsePolicy,MAX_ALERTS} from "./politicalSignalAlertMonitor.mjs";
import {readQuality,ISSUES} from "./politicalSignalDataQuality.mjs";

export const BUILD="NI26-SCHEDULED-INTELLIGENCE-MONITOR-1";
export const SCHEMA="ni26-scheduled-intelligence-monitor-v1";
export const LOCK_NAMESPACE=260026;
const SOURCE_IDS=Object.freeze([...FEED_IDS,"fec_candidate_records"]);
const probeStatuses=new Set(["request_failed","timeout","rate_limited","http_failed","rss_rejected","empty_feed","no_usable_items","date_unavailable","recent_sample","stale_sample"]);
const sourceStatuses=new Set(["completed","no_source_items","import_complete","no_new_records","no_source_rows","source_failed","write_failed","partial_failure","source_or_write_failed","source_unavailable","running","execution_unconfirmed","no_history"]);
const transitions=["opened","reopened","updated","refreshed","resolved"];
const inventoryFields=["total","news","non_news","fec_or_fundraising","source_groups","news_source_groups","news_recorded_72h","news_recorded_7d","fec_recorded_7d","news_approved_feed_tag",...ISSUES.map(x=>x[0]),"duplicate_key_extra_rows","duplicate_news_url_extra_rows"];
const comparisonFields=["total","news","non_news","fec_or_fundraising","news_approved_feed_tag",...ISSUES.map(x=>x[0]),"duplicate_key_extra_rows","duplicate_news_url_extra_rows"];
const base=Object.freeze({phase:"NI.2.6",build:BUILD,schema:SCHEMA,signal_records_changed:0,signals_created:0,signals_deleted:0,ingestion_records_changed:0,automatic_ingestion_performed:false,automatic_repairs:0,schema_changes:0,fec_provider_requests:0,notifications_sent:0,deployments:0,authorization_to_deploy:false,independent_source_verification:false,scheduled_run_history_persisted:false,all_signal_analytics_exclude_acceptance_tests:false});
const allowedCodes=new Set(["NI26_INVALID_ARGUMENT","NI26_EXPLICIT_FIRM_REQUIRED","NI26_INVALID_POLICY","NI26_DATABASE_CONFIG_REQUIRED","NI26_TRANSACTION_INVALID","NI26_CASE_FIRM_NOT_FOUND","NI26_LOCK_BUSY","NI26_LOCK_RELEASE_FAILED","NI26_COORDINATOR_FAILED","NI26_QUALITY_FAILED","NI26_QUALITY_INVALID","NI26_INVENTORY_INVALID","NI26_HISTORY_INVALID","NI26_SOURCE_PROBE_INVALID","NI26_ALERT_FAILED","NI26_ALERT_RESULT_INVALID","NI26_POOL_CLOSE_FAILED","NI26_STARTUP_FAILED"]);
const fail=code=>{throw Object.assign(Error(code),{code})};
const safe=e=>allowedCodes.has(e?.code)?e.code:"NI26_COORDINATOR_FAILED";
const pick=(o,ks)=>Object.fromEntries(ks.map(k=>[k,o[k]]));
const validInt=(v,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(v)&&v>=0&&v<=max;
const int=(v,max=Number.MAX_SAFE_INTEGER)=>{if(!validInt(v,max))fail("NI26_ALERT_RESULT_INVALID");return v};
function one(r){if(!Array.isArray(r?.rows)||r.rows.length!==1||!r.rows[0])fail("NI26_TRANSACTION_INVALID");return r.rows[0]}
function canonicalDate(v){return typeof v==="string"&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v}
export function explicitFirm(v){try{return positiveFirmId(v)}catch{fail("NI26_EXPLICIT_FIRM_REQUIRED")}}
export function configPolicy(env){try{return parsePolicy(env)}catch{fail("NI26_INVALID_POLICY")}}
export function parseArgs(args){
 if(args.length===1&&args[0]==="--preview")return {mode:"preview",probe:false};
 if(!["--audit","--record"].includes(args[0])||args.length>2||args.length===2&&args[1]!=="--probe-feeds")fail("NI26_INVALID_ARGUMENT");
 return {mode:args[0].slice(2),probe:args.length===2};
}
export function previewReport(){return {...base,ok:true,mode:"preview",status:"ni26_scheduled_monitor_plan_ready",exit_code:0,
 database_connections:0,database_writes:0,alert_records_written:0,provider_requests:0,source_network_requests:0,
 explicit_firm_required:true,firm_environment_variable:"NI26_FIRM_ID",record_requires_explicit_flag:true,probe_requires_explicit_flag:true,
 approved_feed_ids:[...FEED_IDS],maximum_rss_request_attempts_per_run:4,maximum_pool_connections:3,maximum_alert_keys_per_firm:MAX_ALERTS,
 critical_exit_code:2,warning_exit_code:0,execution_failure_exit_code:1,source_probes_performed:false,monitoring_performed:false};}
export function startupFailure(code){return {...base,ok:false,mode:"startup",status:"scheduled_monitor_stopped",code:allowedCodes.has(code)?code:"NI26_STARTUP_FAILED",exit_code:1,
 database_connections:0,database_writes:0,alert_records_written:0,provider_requests:0,source_network_requests:0,monitoring_performed:false,alert_commit_outcome:"not_attempted"}}

function qualitySummary(q){
 if(q?.ok!==true||q.phase!=="NI.2.5"||q.build!=="NI25-NEWS-DATA-QUALITY-1"||q.schema!=="ni25-news-data-quality-v1"||q.mode!=="read_only_audit"||
 q.scope!=="explicit_authorized_firm_only"||q.read_only_transaction_confirmed!==true||q.same_snapshot_counts_reconciled!==true||q.live_inventory_performed!==true||
 q.database_writes!==0||q.signal_records_changed!==0||q.alert_records_changed!==0||q.source_network_requests!==0||q.automatic_repairs!==0||
 q.review_queue!==null||q.repairs_supported!==false||q.index?.name!==INDEX_NAME||typeof q.index.verified!=="boolean")fail("NI26_QUALITY_INVALID");
 let inv;try{inv=validateInventory(q.inventory)}catch{fail("NI26_QUALITY_INVALID")}
 const x=q.quality,affected=x?.affected_news_records,without=x?.news_records_without_these_five_flags,flags=x?.missing_field_observations;
 if(!validInt(affected,inv.news)||!validInt(without,inv.news)||!validInt(flags)||x.news_records!==inv.news||affected+without!==inv.news||
  ISSUES.some(([k])=>x.issue_counts?.[k]!==inv[k]||inv[k]>affected)||flags!==ISSUES.reduce((n,[k])=>n+inv[k],0)||affected>flags||
  (flags===0)!==(affected===0)||!validInt(x.manual_source_label?.affected,affected)||
  q.status!==(!q.index.verified?"dedupe_index_attention_required":affected?"evidence_review_required":"no_targeted_missing_fields_found"))fail("NI26_QUALITY_INVALID");
 return {inventory:inv,status:q.status,index_verified:q.index.verified,news_records:inv.news,affected_news_records:affected,news_records_without_these_five_flags:without,
  missing_field_observations:flags,manual_labeled_affected_records:x.manual_source_label.affected,issue_counts:Object.fromEntries(ISSUES.map(([k])=>[k,inv[k]]))};
}
function inventorySnapshot(s){
 if(typeof s?.indexValid!=="boolean"||!Array.isArray(s.feedInventory)||s.feedInventory.length!==FEED_IDS.length)fail("NI26_INVENTORY_INVALID");
 let v;try{v=validateInventory(s.inventory)}catch{fail("NI26_INVENTORY_INVALID")}
 if(s.feedInventory.some((x,i)=>x.feed_id!==FEED_IDS[i]||!validInt(x.stored_records,v.news)||!validInt(x.recorded_72h,x.stored_records))||
 s.feedInventory.reduce((n,x)=>n+x.stored_records,0)!==v.news_approved_feed_tag||s.feedInventory.reduce((n,x)=>n+x.recorded_72h,0)>v.news_recorded_72h)fail("NI26_INVENTORY_INVALID");
 return {inventory:v,indexValid:s.indexValid,feedInventory:s.feedInventory.map(x=>pick(x,["feed_id","stored_records","recorded_72h"]))};
}
function historySummary(h){
 if(h?.ok!==true||h.phase!=="NI.2.2"||h.build!=="NI22-PERSISTENT-INGESTION-HISTORY-1"||h.schema!=="ni22-ingestion-history-v1"||
 !["history_read_complete","no_history_yet"].includes(h.status)||h.scope!=="explicit_authorized_firm_aggregate_only"||
 h.read_only_transaction_confirmed!==true||h.database_writes!==0||h.ingestion_performed!==false||h.signal_records_changed!==0||h.provider_requests!==0||
 h.run_window_per_kind!==100||!Array.isArray(h.sources)||h.sources.length!==SOURCE_IDS.length)fail("NI26_HISTORY_INVALID");
 const windows={};
 for(const kind of ["news","fec"]){
  const r=h.inventory?.[kind],fields=["runs_in_window","running_or_interrupted","unconfirmed_terminal_runs","successful_runs","failed_runs"];
  if(!r||fields.some(k=>!validInt(r[k],100))||typeof r.history_truncated!=="boolean"||
   r.running_or_interrupted+r.unconfirmed_terminal_runs+r.successful_runs+r.failed_runs!==r.runs_in_window||
   ["scanned","inserted","skipped","withheld","failed"].some(k=>!validInt(r.confirmed_counts?.[k])))fail("NI26_HISTORY_INVALID");
  windows[kind]={...pick(r,[...fields,"history_truncated"]),confirmed_counts:pick(r.confirmed_counts,["scanned","inserted","skipped","withheld","failed"])};
 }
 const sources=h.sources.map((s,i)=>{
  if(s?.source_id!==SOURCE_IDS[i]||!sourceStatuses.has(s.latest_status)||["known_attempts","successful_attempts","failed_attempts","unconfirmed_runs","recovery_events_in_window"].some(k=>!validInt(s[k],100))||
   s.known_attempts!==s.successful_attempts+s.failed_attempts||s.consecutive_failures!==null&&!validInt(s.consecutive_failures,s.failed_attempts)||
   typeof s.failure_streak_lower_bound!=="boolean"||[s.last_success_at,s.last_failure_at,s.latest_attempt_completed_at].some(x=>x!==null&&!canonicalDate(x)))fail("NI26_HISTORY_INVALID");
  return pick(s,["source_id","latest_status","known_attempts","successful_attempts","failed_attempts","unconfirmed_runs","last_success_at","last_failure_at","latest_attempt_completed_at","consecutive_failures","failure_streak_lower_bound","recovery_events_in_window"]);
 });
 if((h.status==="no_history_yet")!==(windows.news.runs_in_window+windows.fec.runs_in_window===0))fail("NI26_HISTORY_INVALID");
 return {status:h.status,run_window_per_kind:100,runs:windows,sources};
}
function alertCounts(s){
 const r={active:int(s?.active,MAX_ALERTS),critical:int(s?.critical,MAX_ALERTS),warning:int(s?.warning,MAX_ALERTS),resolved:int(s?.resolved,MAX_ALERTS)};
 if(r.active!==r.critical+r.warning||r.active+r.resolved>MAX_ALERTS)fail("NI26_ALERT_RESULT_INVALID");return r;
}
function key(v){return typeof v==="string"&&/^[A-Z0-9_]{1,75}:(?:firm|news|fec|national_elections|senate_races|governor_races|campaign_finance|fec_candidate_records)$/.test(v)}
function keyList(rows){
 if(!Array.isArray(rows)||rows.length>MAX_ALERTS||rows.some(x=>!key(x))||new Set(rows).size!==rows.length)fail("NI26_ALERT_RESULT_INVALID");
 return rows;
}
function alertSummary(a,mode,probe,policy,requests){
 const record=mode==="record";
 if(a?.ok!==true||a.phase!=="NI.2.3"||a.build!=="NI23-INTELLIGENCE-ALERT-MONITORING-1"||a.mode!==mode||a.status!==(record?"alerts_recorded":"alert_audit_complete")||
 a.firm_scope!=="explicit_authorized_firm_only"||a.read_only_transaction_confirmed!==!record||a.inventory_history_read_only!==true||
 a.transitions_applied!==record||a.signal_records_changed!==0||a.ingestion_records_changed!==0||a.automatic_ingestion_performed!==false||
 a.schema_changes!==0||a.notifications_sent!==0||a.provider_requests!==requests||requests!==(probe?FEED_IDS.length:0)||
 !canonicalDate(a.as_of)||a.policy?.consecutive_failures_critical!==policy.consecutive_failures_critical||a.policy?.confirmed_success_max_age_hours!==policy.confirmed_success_max_age_hours)fail("NI26_ALERT_RESULT_INVALID");
 const stored=alertCounts(a.stored_state),projected=alertCounts(a.projected_state);
 const health=projected.critical?"critical":projected.warning?"warning":"no_active_alerts";
 if(a.health!==health||a.exit_code!==(health==="critical"?2:0)||record&&Object.keys(stored).some(k=>stored[k]!==projected[k]))fail("NI26_ALERT_RESULT_INVALID");
 const t=Object.fromEntries(transitions.map(k=>[k,int(a.transitions?.[k],MAX_ALERTS)])),changes=Object.values(t).reduce((n,x)=>n+x,0);
 if(changes>MAX_ALERTS||a.alert_records_written!==(record?changes:0)||a.database_writes!==a.alert_records_written)fail("NI26_ALERT_RESULT_INVALID");
 if(!Array.isArray(a.active_conditions)||a.active_conditions.length>MAX_ALERTS||a.active_conditions.some(x=>!key(x?.alert_key)||!["warning","critical"].includes(x.severity)))fail("NI26_ALERT_RESULT_INVALID");
 keyList(a.active_conditions.map(x=>x.alert_key));
 const active=a.active_conditions.map(x=>pick(x,["alert_key","severity"]));
 const unknown=keyList(a.unknown_conditions),retained=keyList(a.retained_active_unobserved);
 if(retained.some(k=>!unknown.includes(k))||active.some(x=>unknown.includes(x.alert_key))||active.length+retained.length!==projected.active)fail("NI26_ALERT_RESULT_INVALID");
 if(!Array.isArray(a.alerts)||a.alerts.length!==stored.active+stored.resolved||
 a.alerts.some(x=>!key(x?.alert_key)||!["active","resolved"].includes(x.state)||!["warning","critical"].includes(x.severity)))fail("NI26_ALERT_RESULT_INVALID");
 keyList(a.alerts.map(x=>x.alert_key));
 if(a.alerts.filter(x=>x.state==="active"&&x.severity==="critical").length!==stored.critical||a.alerts.filter(x=>x.state==="active"&&x.severity==="warning").length!==stored.warning||a.alerts.filter(x=>x.state==="resolved").length!==stored.resolved)fail("NI26_ALERT_RESULT_INVALID");
 const probes=a.observations?.probe_sources;
 if(!probe&&probes!==null||probe&&(!Array.isArray(probes)||probes.length!==FEED_IDS.length||
 probes.some((x,i)=>x.source_id!==FEED_IDS[i]||!probeStatuses.has(x.status)||x.http_status!==null&&(!Number.isInteger(x.http_status)||x.http_status<100||x.http_status>599)||x.latest_sample_age_hours!==null&&!validInt(x.latest_sample_age_hours))))fail("NI26_ALERT_RESULT_INVALID");
 return {as_of:a.as_of,health,stored_state:stored,projected_state:projected,transitions:t,transitions_applied:record,alert_records_written:a.alert_records_written,
  active_conditions:active,retained_active_unobserved:retained,unknown_conditions_count:unknown.length,source_probes:probe?probes.map(p=>pick(p,["source_id","status","http_status","latest_sample_age_hours"])):null};
}
const readersDefault={quality:readQuality,inventory:readInventory,history:readHistory,monitor:monitorAlerts,probe:probeFeeds};

// The scheduler's separate transaction-level lock prevents overlapping NI26 runs
// for one firm; the existing NI23 writer lock still protects alert persistence.
// Independent inventory/quality/history snapshots are deliberately NOT called atomic.
export async function runScheduledMonitor(pool,{mode,probe=false,firmId,policy=configPolicy({}),fetchFeed}={},deps=readersDefault){
 const firm=explicitFirm(firmId);
 if(!["audit","record"].includes(mode)||typeof probe!=="boolean"||probe&&typeof fetchFeed!=="function")fail("NI26_INVALID_ARGUMENT");
 const p=configPolicy({NI23_FAILURE_THRESHOLD:policy?.consecutive_failures_critical,NI23_SUCCESS_MAX_AGE_HOURS:policy?.confirmed_success_max_age_hours});
 const record=mode==="record",runId=randomUUID(),start=Date.now();
 let c,begun=false,discard=false,stage="connect",quality=null,inventory=null,history=null,alerts=null,requests=0,probeViolation=false,probeCompleted=false,probeCalls=0,
 qualityCalls=0,inventoryCalls=0,historyCalls=0,monitorCalled=false,upstreamAlertCode=null,upstreamAlertStage=null,commitOutcome="not_attempted",writes=0,result;
 const core=()=>({...base,run_id:runId,mode,started_at:new Date(start).toISOString(),completed_at:new Date().toISOString(),duration_ms:Math.max(0,Date.now()-start),
  explicit_firm_scope:true,firm_id:firm,provider_requests:requests,source_network_requests:requests,source_probe_requested:probe,source_probes_performed:requests>0,source_probe_cycle_completed:probeCompleted,maximum_pool_connections:3,
  database_writes:writes,alert_records_written:writes,alert_commit_outcome:commitOutcome,policy:p,atomic_snapshot_across_services:false,automatic_retry_performed:false});
 try{
  c=await pool.connect();
  stage="coordinator_transaction";
  try{await c.query("BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY");begun=true}catch{discard=true;fail("NI26_TRANSACTION_INVALID")}
  for(const sql of ["SET LOCAL statement_timeout='10s'","SET LOCAL lock_timeout='2s'","SET LOCAL idle_in_transaction_session_timeout='300s'","SET LOCAL row_security=off","SET LOCAL search_path=pg_catalog,public"])await c.query(sql);
  const tx=one(await c.query("SELECT current_setting('transaction_read_only') AS read_only,current_setting('transaction_isolation') AS isolation,current_setting('row_security') AS row_security"));
  if(tx.read_only!=="on"||tx.isolation!=="read committed"||tx.row_security!=="off")fail("NI26_TRANSACTION_INVALID");
  stage="firm";try{await assertFirmExists(c,firm)}catch(e){if(e.code==="NI12_FIRM_NOT_FOUND")fail("NI26_CASE_FIRM_NOT_FOUND");throw e}
  stage="coordinator_lock";if(one(await c.query("SELECT pg_try_advisory_xact_lock($1::int,$2::int) AS locked",[LOCK_NAMESPACE,firm])).locked!==true)fail("NI26_LOCK_BUSY");
  stage="quality";
  try{qualityCalls++;quality=qualitySummary(await deps.quality(pool,firm,{review:false,afterId:0}))}catch(e){fail(e?.code==="NI26_QUALITY_INVALID"?e.code:"NI26_QUALITY_FAILED")}
  stage="alert_evaluation";
  monitorCalled=true;if(record){commitOutcome="unconfirmed";writes=null}
  const a=await deps.monitor(pool,{mode,firmId:firm,probe,fetchFeed,policy:p,failOnCritical:true},{
   readInventory:async(db,id)=>{if(db!==pool||id!==firm||++inventoryCalls!==1)fail("NI26_INVENTORY_INVALID");const raw=await deps.inventory(db,id);inventory=inventorySnapshot(raw);return raw},
   readHistory:async(db,id)=>{if(db!==pool||id!==firm||++historyCalls!==1)fail("NI26_HISTORY_INVALID");const raw=await deps.history(db,id);history=historySummary(raw);return raw},
   probeFeeds:async(fn)=>{
    if(!probe||fn!==fetchFeed||++probeCalls!==1||DEFAULT_FEEDS.length!==FEED_IDS.length)fail("NI26_SOURCE_PROBE_INVALID");
    const rows=await deps.probe(async(url,opts)=>{
     if(requests>=DEFAULT_FEEDS.length||url!==DEFAULT_FEEDS[requests]){probeViolation=true;fail("NI26_SOURCE_PROBE_INVALID")}
     requests++;return fetchFeed(url,opts);
    });
    if(probeViolation||requests!==FEED_IDS.length)fail("NI26_SOURCE_PROBE_INVALID");
    probeCompleted=true;return rows;
   }
  });
  if(a?.ok!==true){
   if(typeof a?.code==="string"&&/^NI23_[A-Z_]{1,60}$/.test(a.code))upstreamAlertCode=a.code;
   if(["connect","transaction","lock","scope","schema","inventory","history","probe","clock","read_alerts","record","commit","rollback"].includes(a?.stage))upstreamAlertStage=a.stage;
   // Only a recognizable NI23 failure report can confirm rollback; never assume
   // zero writes after an unknown response or an uncertain COMMIT.
   if(record&&a?.phase==="NI.2.3"&&a.build==="NI23-INTELLIGENCE-ALERT-MONITORING-1"&&a.mode===mode&&a.status==="alert_monitor_stopped"&&a.exit_code===1&&a.commit_outcome_uncertain===false&&a.database_writes===0&&a.alert_records_written===0){writes=0;commitOutcome="not_committed"}
   fail("NI26_ALERT_FAILED");
  }
  stage="alert_result_validation";
  alerts=alertSummary(a,mode,probe,p,requests);
  if(record){writes=alerts.alert_records_written;commitOutcome="committed"}
  if(probeCompleted!==probe||!inventory||!history||qualityCalls!==1||inventoryCalls!==1||historyCalls!==1||probeCalls!==(probe?1:0)||probeViolation)fail("NI26_ALERT_RESULT_INVALID");
  const matching=quality.index_verified===inventory.indexValid&&comparisonFields.every(k=>quality.inventory[k]===inventory.inventory[k]);
  const health=alerts.health==="critical"||!quality.index_verified?"critical":alerts.health==="warning"||quality.affected_news_records>0||!matching?"warning":"no_active_alerts";
  const {inventory:unused,...qualityPublic}=quality;
  stage="coordinator_release";
  try{await c.query("ROLLBACK");begun=false}catch{discard=true;fail("NI26_LOCK_RELEASE_FAILED")}
  result={...core(),ok:true,execution_completed:true,status:record?"scheduled_alerts_recorded":"scheduled_audit_complete",health,healthy:health==="no_active_alerts",exit_code:health==="critical"?2:0,
   coordinator_lock_verified:true,inventory_history_read_only:true,quality_read_only:true,inventory_quality_counts_agree:matching,
   inventory:{...pick(inventory.inventory,inventoryFields),dedupe_index_verified:inventory.indexValid},feed_inventory:inventory.feedInventory,
   quality:qualityPublic,ingestion_history:history,alerts,
   interpretation:{
    health:"Operational conditions only. A successful run may have warnings; critical conditions exit 2; execution failures exit 1.",
    snapshots:"Quality, inventory, history and alert state are separate snapshots. A count difference may reflect ongoing ingestion; it is not silently treated as equality.",
    probes:"At most one request attempt to each of four fixed RSS feeds, no retries. HTTP and parser results are not evidence verification or ingestion success.",
    history:"FEC and RSS ingestion outcomes come from existing bounded history, not new imports. Unconfirmed or overlapping outcomes are not treated as recovery.",
    writes:"Only NI23 alert lifecycle rows may be changed in record mode. Legacy cases are not classified or repaired from this run.",
    scheduling:"This is an execution report, not proof of a configured schedule, notification delivery, or persistent monitor run history."}};
 }catch(e){
  const code=safe(e);let rollbackFailed=false;
  if(begun){try{await c.query("ROLLBACK");begun=false}catch{discard=true;rollbackFailed=true}}
  result={...core(),ok:false,execution_completed:false,status:"scheduled_monitor_stopped",code:rollbackFailed?"NI26_LOCK_RELEASE_FAILED":code,stage,exit_code:1,
   alert_monitor_invoked:monitorCalled,upstream_alert_code:upstreamAlertCode,upstream_alert_stage:upstreamAlertStage,quality_read_completed:quality!==null,inventory_read_completed:inventory!==null,history_read_completed:history!==null,
   alert_result_validated:alerts!==null,manual_review_required:commitOutcome==="unconfirmed",automatic_retry_performed:false};
 }finally{
  if(c)try{c.release(discard||begun)}catch{result={...result,ok:false,execution_completed:false,status:"scheduled_monitor_stopped",code:"NI26_LOCK_RELEASE_FAILED",stage:"connection_release",exit_code:1}}
 }
 return result;
}
