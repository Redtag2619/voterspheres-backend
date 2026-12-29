// Evaluate only fixed operational conditions; unknown observations never resolve an alert.
import { positiveFirmId,assertFirmExists } from "./politicalSignalIntegrity.mjs";
import { FEED_IDS,readInventory,buildReport,probeFeeds } from "./politicalSignalReliability.mjs";
import { readHistory } from "./politicalSignalIngestionHistory.mjs";
import { checkHistorySchema } from "./politicalSignalHistorySchema.mjs";
import { TABLE,base,checkAlertSchema,one,fail,safeCode } from "./politicalSignalAlertSchema.mjs";
export const DEFAULT_POLICY=Object.freeze({consecutive_failures_critical:3,confirmed_success_max_age_hours:72});
const allSources=Object.freeze([...FEED_IDS,"fec_candidate_records"]);
const criticalInventory=["DEDUPE_INDEX_MISSING_OR_INVALID","DUPLICATE_KEY_EXTRA_ROWS","NON_STRING_KEYS","WHITESPACE_KEYS","OVERSIZED_KEYS"];
const warningInventory=["DUPLICATE_NEWS_URL_EXTRA_ROWS","MISSING_SOURCE_LABEL","NEWS_MISSING_LINK","NEWS_MISSING_PUBLICATION_METADATA","NEWS_UNCLASSIFIED","NEWS_MISSING_KEY","NEWS_WITHOUT_FEED_TAG","NEWS_OTHER_FEED_TAG","MISSING_OR_INVALID_RECORDED_TIME","FUTURE_RECORDED_TIME","MISSING_OR_INVALID_OBSERVED_TIME","FUTURE_OBSERVED_TIME","NO_STORED_SIGNALS","NO_STORED_NEWS","NO_NEWS_RECORDED_WITHIN_72H"];
const probeFailures=new Set(["request_failed","timeout","rate_limited","http_failed","rss_rejected"]);
const inconclusive=new Set(["empty_feed","no_usable_items","date_unavailable"]);
const probeStatuses=new Set([...probeFailures,...inconclusive,"recent_sample","stale_sample"]);
const successful=new Set(["completed","no_source_items","import_complete","no_new_records","no_source_rows"]);
const failed=new Set(["source_failed","write_failed","partial_failure","source_or_write_failed","source_unavailable"]);
const unknown=new Set(["running","execution_unconfirmed","no_history"]);
const specs=new Map();
function register(code,scope,severities,reasons){
 const key=code+":"+scope;specs.set(key,{code,scope,severities,reasons});return key;
}
for(const code of criticalInventory)register(code,"firm",["critical"],[code]);
for(const code of warningInventory)register(code,"firm",["warning"],[code]);
for(const id of FEED_IDS){
 register("NO_RECENT_STORED_FEED_RECORDS",id,["warning"],["NO_RECENT_STORED_FEED_RECORDS"]);
 register("RSS_PROBE_FAILURE",id,["warning"],[...probeFailures]);
 register("RSS_SAMPLE_STALE",id,["warning"],["stale_sample"]);
 register("RSS_SAMPLE_INCONCLUSIVE",id,["warning"],[...inconclusive]);
}
register("ALL_RSS_PROBES_FAILED","firm",["critical"],["all_probe_failures"]);
for(const id of allSources){
 register("NO_INGESTION_HISTORY_IN_WINDOW",id,["warning"],["no_history"]);
 register("INGESTION_ATTEMPT_FAILED",id,["warning","critical"],["latest_attempt_failed","repeated_confirmed_failures"]);
 register("NO_RECENT_CONFIRMED_INGESTION_SUCCESS",id,["warning"],["no_confirmed_success_in_window","confirmed_success_stale"]);
}
for(const kind of ["news","fec"]){
 register("RUNNING_OR_INTERRUPTED",kind,["warning"],["running_or_interrupted"]);
 register("UNCONFIRMED_TERMINAL_RUNS",kind,["warning"],["unconfirmed_terminal"]);
}
export const MAX_ALERTS=specs.size;
function bounded(value,def,min,max){
 if(value===undefined)return def;
 if(!["string","number"].includes(typeof value)||!/^\d+$/.test(String(value))||!Number.isSafeInteger(Number(value))||Number(value)<min||Number(value)>max)fail("NI23_INVALID_ARGUMENT");
 return Number(value);
}
const count=v=>{if(!Number.isSafeInteger(v)||v<0)fail("NI23_INVALID_OBSERVATION");return v;};
export function parsePolicy(env={}){
 return {consecutive_failures_critical:bounded(env.NI23_FAILURE_THRESHOLD,3,2,20),confirmed_success_max_age_hours:bounded(env.NI23_SUCCESS_MAX_AGE_HOURS,72,1,720)};
}
export function parseArgs(args){
 if(args.length===1&&args[0]==="--preview")return {mode:"preview",probe:false,failOnCritical:false};
 if(!["--audit","--record"].includes(args[0])||new Set(args).size!==args.length||args.slice(1).some(a=>!["--probe-feeds","--fail-on-critical"].includes(a)))fail("NI23_INVALID_ARGUMENT");
 return {mode:args[0].slice(2),probe:args.includes("--probe-feeds"),failOnCritical:args.includes("--fail-on-critical")};
}
export function explicitFirm(value){try{return positiveFirmId(value)}catch{fail("NI23_FIRM_REQUIRED")}}
export function previewReport(){
 return {...base,ok:true,status:"alert_monitor_plan_ready",mode:"preview",database_connections:0,database_writes:0,alert_records_written:0,provider_requests:0,
  firm_required:true,alert_schema_required:true,record_requires_explicit_flag:true,feed_probe_opt_in:true,default_policy:DEFAULT_POLICY,maximum_alert_keys_per_firm:MAX_ALERTS,
  fail_on_critical_opt_in:true};
}
function date(v){
 if(!(v instanceof Date)&&typeof v!=="string")fail("NI23_CLOCK_INVALID");
 const d=new Date(v);if(!Number.isFinite(d.getTime()))fail("NI23_CLOCK_INVALID");return d.toISOString();
}
function observedTime(v,now){if(v===null)return null;const s=date(v);if(s>now)fail("NI23_INVALID_OBSERVATION");return s;}
function emptyAssessment(){return new Map([...specs].map(([key])=>[key,{alert_key:key,observed:null,severity:null,reason:null}]));}
function setAssessment(out,key,condition,severity,reason){
 const s=specs.get(key);
 if(!s||![true,false,null].includes(condition)||condition===true&&(!s.severities.includes(severity)||!s.reasons.includes(reason)))fail("NI23_INVALID_OBSERVATION");
 out.set(key,{alert_key:key,observed:condition,severity:condition===true?severity:null,reason:condition===true?reason:null});
}
export function evaluate(snapshot,history,probes,policyValue,asOf){
 const now=date(asOf),policy=parsePolicy({NI23_FAILURE_THRESHOLD:policyValue?.consecutive_failures_critical,NI23_SUCCESS_MAX_AGE_HOURS:policyValue?.confirmed_success_max_age_hours});
 if(history?.ok!==true||history.schema!=="ni22-ingestion-history-v1"||!["history_read_complete","no_history_yet"].includes(history.status)||!Array.isArray(history.sources)||history.sources.length!==allSources.length)fail("NI23_INVALID_OBSERVATION");
 const out=emptyAssessment(),set=(code,scope,condition,severity,reason)=>setAssessment(out,code+":"+scope,condition,severity,reason);
 // Only the trusted NI21 aggregate report provides inventory alerts; absence means evaluated false.
 const inventoryReport=buildReport(snapshot,null);
 const sourceObservations=[];
 for(const code of criticalInventory)set(code,"firm",false,null,null);
 for(const code of warningInventory)set(code,"firm",false,null,null);
 for(const id of FEED_IDS)set("NO_RECENT_STORED_FEED_RECORDS",id,false,null,null);
 for(const alert of inventoryReport.alerts){
  const scope=alert.code==="NO_RECENT_STORED_FEED_RECORDS"?alert.feed_id:"firm";
  set(alert.code,scope,true,alert.severity,alert.code);
 }
 if(probes!==null){
  if(!Array.isArray(probes)||probes.length!==FEED_IDS.length||probes.some((p,i)=>p.feed_id!==FEED_IDS[i]||!probeStatuses.has(p.status)))fail("NI23_INVALID_OBSERVATION");
  for(const p of probes){
   const bad=probeFailures.has(p.status),sampleUnknown=inconclusive.has(p.status);
   set("RSS_PROBE_FAILURE",p.feed_id,bad,"warning",p.status);
   set("RSS_SAMPLE_STALE",p.feed_id,p.status==="stale_sample"?true:p.status==="recent_sample"?false:null,"warning",p.status);
   set("RSS_SAMPLE_INCONCLUSIVE",p.feed_id,bad?null:sampleUnknown,"warning",p.status);
  }
  const all=probes.every(p=>probeFailures.has(p.status));
  set("ALL_RSS_PROBES_FAILED","firm",all,"critical","all_probe_failures");
 }
 for(const [i,s] of history.sources.entries()){
  const id=allSources[i];
  if(s.source_id!==id||!successful.has(s.latest_status)&&!failed.has(s.latest_status)&&!unknown.has(s.latest_status))fail("NI23_INVALID_OBSERVATION");
  const attempts=count(s.known_attempts),successes=count(s.successful_attempts),failures=count(s.failed_attempts),unconfirmed=count(s.unconfirmed_runs);
  count(s.recovery_events_in_window);
  if(attempts!==successes+failures||s.consecutive_failures!==null&&count(s.consecutive_failures)>failures)fail("NI23_INVALID_OBSERVATION");
  const lastSuccess=observedTime(s.last_success_at,now),lastFailure=observedTime(s.last_failure_at,now),latest=observedTime(s.latest_attempt_completed_at,now);
  if((successes>0)!==(lastSuccess!==null)||(failures>0)!==(lastFailure!==null)||(attempts>0)!==(latest!==null)||s.latest_status==="no_history"&&(attempts||unconfirmed))fail("NI23_INVALID_OBSERVATION");
  set("NO_INGESTION_HISTORY_IN_WINDOW",id,s.latest_status==="no_history","warning","no_history");
  // A missing or unknown outcome or overlapping completion order is not recovery evidence.
  const hasFailure=failed.has(s.latest_status);
  if(hasFailure&&(!failures||!lastFailure)||successful.has(s.latest_status)&&(!successes||!lastSuccess))fail("NI23_INVALID_OBSERVATION");
  const cleanSuccess=successful.has(s.latest_status)&&lastSuccess===latest&&(!lastFailure||lastSuccess>lastFailure);
  const repeated=hasFailure&&s.consecutive_failures!==null&&s.consecutive_failures>=policy.consecutive_failures_critical;
  set("INGESTION_ATTEMPT_FAILED",id,hasFailure?true:cleanSuccess?false:null,repeated?"critical":"warning",repeated?"repeated_confirmed_failures":"latest_attempt_failed");
  sourceObservations.push({source_id:id,latest_status:s.latest_status,known_attempts:attempts,successful_attempts:successes,failed_attempts:failures,unconfirmed_runs:unconfirmed,
   last_success_at:lastSuccess,last_failure_at:lastFailure,consecutive_failures:s.consecutive_failures,failure_streak_lower_bound:s.failure_streak_lower_bound===true,
   recovery_events_in_window:s.recovery_events_in_window});
  const stale=lastSuccess===null?attempts>0?true:null:Date.parse(now)-Date.parse(lastSuccess)>policy.confirmed_success_max_age_hours*3600000;
  set("NO_RECENT_CONFIRMED_INGESTION_SUCCESS",id,stale,"warning",lastSuccess===null?"no_confirmed_success_in_window":"confirmed_success_stale");
 }
 for(const kind of ["news","fec"]){
  const v=history.inventory?.[kind];if(!v||typeof v.history_truncated!=="boolean")fail("NI23_INVALID_OBSERVATION");
  const total=count(v.runs_in_window),running=count(v.running_or_interrupted),unconfirmed=count(v.unconfirmed_terminal_runs);
  if(total>100||running+unconfirmed+count(v.successful_runs)+count(v.failed_runs)!==total)fail("NI23_INVALID_OBSERVATION");
  set("RUNNING_OR_INTERRUPTED",kind,running?true:v.history_truncated?null:false,"warning","running_or_interrupted");
  set("UNCONFIRMED_TERMINAL_RUNS",kind,unconfirmed?true:v.history_truncated?null:false,"warning","unconfirmed_terminal");
 }
 return {as_of:now,policy,conditions:[...out.values()],observations:{
  inventory_alerts:inventoryReport.alerts.map(({code,severity,feed_id,count})=>({code,severity,...(feed_id===undefined?{}:{feed_id}),...(count===undefined?{}:{count})})),
  ingestion_sources:sourceObservations,probe_sources:probes===null?null:probes.map(p=>({source_id:p.feed_id,status:p.status,
   http_status:Number.isInteger(p.http_status)&&p.http_status>=100&&p.http_status<=599?p.http_status:null,
   latest_sample_age_hours:Number.isSafeInteger(p.latest_sample_age_hours)&&p.latest_sample_age_hours>=0?p.latest_sample_age_hours:null}))
 }};
}
function validatedRow(row,firm){
 const s=specs.get(row?.alert_key);
 if(!s||row.firm_id!==firm||!["active","resolved"].includes(row.state)||!s.severities.includes(row.severity)||!s.reasons.includes(row.reason)||!Number.isInteger(row.activation_count)||row.activation_count<1||row.activation_count>2147483647)fail("NI23_INVALID_ALERT_STATE");
 const first_detected_at=date(row.first_detected_at),last_observed_at=date(row.last_observed_at),last_changed_at=date(row.last_changed_at);
 if(first_detected_at>last_changed_at||last_changed_at>last_observed_at)fail("NI23_INVALID_ALERT_STATE");
 return {firm_id:firm,alert_key:row.alert_key,state:row.state,severity:row.severity,reason:row.reason,activation_count:row.activation_count,first_detected_at,last_observed_at,last_changed_at};
}
export function planTransitions(rows,assessment,firmValue){
 const firm=explicitFirm(firmValue),now=date(assessment.as_of);
 if(!Array.isArray(rows)||rows.length>MAX_ALERTS||!Array.isArray(assessment.conditions)||assessment.conditions.length!==MAX_ALERTS)fail("NI23_INVALID_ALERT_STATE");
 const previous=new Map();for(const raw of rows){const v=validatedRow(raw,firm);if(previous.has(v.alert_key))fail("NI23_INVALID_ALERT_STATE");if(v.last_observed_at>now)fail("NI23_STALE_EVALUATION");previous.set(v.alert_key,v)}
 const next=new Map(previous),changes=[],unknownActive=[],seen=new Set();
 for(const condition of assessment.conditions){
  const {alert_key:key,observed,severity,reason}=condition,s=specs.get(key),old=previous.get(key);
  if(!s||seen.has(key)||![true,false,null].includes(observed)||observed===true&&(!s.severities.includes(severity)||!s.reasons.includes(reason)))fail("NI23_INVALID_OBSERVATION");
  seen.add(key);
  if(observed===null){if(old?.state==="active")unknownActive.push(key);continue;}
  let action,v;
  if(observed===true){
   if(!old){action="opened";v={firm_id:firm,alert_key:key,state:"active",severity,reason,activation_count:1,first_detected_at:now,last_observed_at:now,last_changed_at:now};}
   else if(old.state==="resolved"){
    if(old.activation_count===2147483647)fail("NI23_INVALID_ALERT_STATE");
    action="reopened";v={...old,state:"active",severity,reason,activation_count:old.activation_count+1,last_observed_at:now,last_changed_at:now};
   }else{
    const changed=old.severity!==severity||old.reason!==reason;
    action=changed?"updated":"refreshed";v={...old,severity,reason,last_observed_at:now,last_changed_at:changed?now:old.last_changed_at};
   }
  }else if(old?.state==="active"){action="resolved";v={...old,state:"resolved",last_observed_at:now,last_changed_at:now};}
  else continue;
  changes.push({action,row:v});next.set(key,v);
 }
 return {changes,rows:[...next.values()],unknownActive};
}
const SELECT=`/* NI23 scoped alerts */
 SELECT firm_id,alert_key,state,severity,reason,activation_count,first_detected_at,last_observed_at,last_changed_at
 FROM ${TABLE} WHERE firm_id=$1 ORDER BY alert_key LIMIT $2`;
const INSERT=`/* NI23 open alert */ INSERT INTO ${TABLE}
 (firm_id,alert_key,state,severity,reason,activation_count,first_detected_at,last_observed_at,last_changed_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING alert_key`;
const UPDATE=`/* NI23 update alert */ UPDATE ${TABLE}
 SET state=$3,severity=$4,reason=$5,activation_count=$6,last_observed_at=$8,last_changed_at=$9
 WHERE firm_id=$1 AND alert_key=$2 AND first_detected_at=$7 RETURNING alert_key`;
const values=r=>[r.firm_id,r.alert_key,r.state,r.severity,r.reason,r.activation_count,r.first_detected_at,r.last_observed_at,r.last_changed_at];
const TX="SELECT current_setting('transaction_read_only') AS read_only,current_setting('transaction_isolation') AS isolation,current_setting('row_security') AS row_security";
async function begin(c,record){
 await c.query(record?"BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE":"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
}
async function confirm(c,record){
 for(const sql of ["SET LOCAL statement_timeout='15s'","SET LOCAL lock_timeout='2s'","SET LOCAL row_security=off","SET LOCAL TIME ZONE 'UTC'","SET LOCAL search_path=pg_catalog,public"])await c.query(sql);
 const t=one(await c.query(TX));
 if(t.read_only!==(record?"off":"on")||t.isolation!==(record?"read committed":"repeatable read")||t.row_security!=="off")fail("NI23_TRANSACTION_MISMATCH");
}
function publicRows(rows){
 return rows.map(({firm_id,alert_key,...row})=>({alert_key,code:specs.get(alert_key).code,scope:specs.get(alert_key).scope,...row}));
}
function summary(rows){return {active:rows.filter(r=>r.state==="active").length,critical:rows.filter(r=>r.state==="active"&&r.severity==="critical").length,warning:rows.filter(r=>r.state==="active"&&r.severity==="warning").length,resolved:rows.filter(r=>r.state==="resolved").length};}
export async function monitorAlerts(pool,{mode,firmId,probe=false,fetchFeed,policy=DEFAULT_POLICY,failOnCritical=false}={},readers={readInventory,readHistory,probeFeeds}){
 const firm=explicitFirm(firmId),record=mode==="record";if(!["record","audit"].includes(mode)||typeof probe!=="boolean"||typeof failOnCritical!=="boolean"||probe&&typeof fetchFeed!=="function")fail("NI23_INVALID_ARGUMENT");
 let c,begun=false,discard=false,uncertain=false,stage="connect",writes=0,probes=null,probeStarted=false;
 try{
  c=await pool.connect();stage="transaction";await begin(c,record);begun=true;await confirm(c,record);
  // Serializes the entire record cycle for this firm. Audit never acquires a writer lock.
  if(record){stage="lock";if(one(await c.query("SELECT pg_try_advisory_xact_lock($1::int,$2::int) AS locked",[230023,firm])).locked!==true)fail("NI23_LOCK_BUSY");}
  stage="scope";await assertFirmExists(c,firm);
  stage="schema";if(!await checkAlertSchema(c)||!await checkHistorySchema(c))fail("NI23_SCHEMA_INVALID");
  // NI21 and NI22 each use their own independent read-only repeatable-read transaction.
  // The writer lock excludes other record monitors, not live importers.
  stage="inventory";const inventory=await readers.readInventory(pool,firm);
  stage="history";const history=await readers.readHistory(pool,firm);
  if(probe){stage="probe";probeStarted=true;probes=await readers.probeFeeds(fetchFeed);}
  stage="clock";const now=date(one(await c.query("SELECT clock_timestamp() AS as_of")).as_of);
  const assessment=evaluate(inventory,history,probes,policy,now);
  stage="read_alerts";const existing=(await c.query(SELECT+(record?" FOR UPDATE":""),[firm,MAX_ALERTS+1])).rows;
  const plan=planTransitions(existing,assessment,firm);
  const state=summary(record?plan.rows:existing),projected=summary(plan.rows);
  const transitions=Object.fromEntries(["opened","reopened","updated","refreshed","resolved"].map(a=>[a,plan.changes.filter(x=>x.action===a).length]));
  const recovery_events_in_history_window=history.sources.map(s=>({source_id:s.source_id,count:count(s.recovery_events_in_window)}));
  if(record){
   stage="record";for(const change of plan.changes){const receipt=one(await c.query(change.action==="opened"?INSERT:UPDATE,values(change.row)));if(receipt.alert_key!==change.row.alert_key)fail("NI23_INVALID_DB_RESULT");writes++;}
   stage="commit";try{await c.query("COMMIT");begun=false;}catch{uncertain=true;throw Error("commit");}
  }else{
   stage="rollback";try{await c.query("ROLLBACK");begun=false;}catch{discard=true;fail("NI23_ROLLBACK_FAILED")}
  }
  const health=projected.critical?"critical":projected.warning?"warning":"no_active_alerts";
  return {...base,ok:true,mode,status:record?"alerts_recorded":"alert_audit_complete",health,exit_code:failOnCritical&&health==="critical"?2:0,as_of:now,
   firm_scope:"explicit_authorized_firm_only",read_only_transaction_confirmed:!record,inventory_history_read_only:true,
   alert_records_written:writes,database_writes:writes,schema_changes:0,provider_requests:probes?.length??0,
   policy:assessment.policy,observations:assessment.observations,stored_state:state,projected_state:projected,transitions,transitions_applied:record,
   active_conditions:assessment.conditions.filter(x=>x.observed===true),unknown_conditions:assessment.conditions.filter(x=>x.observed===null).map(x=>x.alert_key),
   retained_active_unobserved:plan.unknownActive,alerts:publicRows(record?plan.rows:existing),
   recovery_events_in_history_window,
   interpretation:{scope:"Inventory and history are separate read-only snapshots; no atomic source freshness guarantee.",resolution:"Condition clearing is not a guarantee of provider recovery; unobserved conditions are retained.",interruption:"Open runs may still be active, not necessarily failed; no retry or reconciliation.",history:"Only latest 100 runs per kind; prior events may be truncated.",freshness:"Recorded success, source sample freshness and independent publisher verification are distinct."}};
 }catch(e){
  if(begun){try{await c.query("ROLLBACK");begun=false;}catch{discard=true;uncertain=record;}}
  return {...base,ok:false,mode,status:"alert_monitor_stopped",stage,code:safeCode(e),exit_code:1,alert_records_written:uncertain?null:0,database_writes:uncertain?null:0,schema_changes:0,provider_requests:probes?.length??(probeStarted?null:0),commit_outcome_uncertain:uncertain};
 }finally{if(c)c.release(discard||uncertain);}
}
