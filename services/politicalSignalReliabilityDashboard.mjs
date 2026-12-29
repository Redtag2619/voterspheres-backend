// NI.2.4: reuse the production NI23 audit engine, not the record/probe path.
import {monitorAlerts,parsePolicy,explicitFirm,MAX_ALERTS} from "./politicalSignalAlertMonitor.mjs";
import {readInventory} from "./politicalSignalReliability.mjs";
import {readHistory} from "./politicalSignalIngestionHistory.mjs";
import {directoryCapabilities} from "./politicalSignalDirectoryRoute.mjs";
import {validateReliabilityDashboard} from "./politicalSignalReliabilityDashboardContract.mjs";

const numbers=(obj,keys)=>Object.fromEntries(keys.map(k=>[k,obj?.[k]]));
const totals=["active","critical","warning","resolved"];
const runCounts=["runs_in_window","history_truncated","running_or_interrupted","unconfirmed_terminal_runs","successful_runs","failed_runs"];
const observations=["total","news","non_news","fec_or_fundraising","source_groups","news_recorded_72h","news_recorded_7d","fec_recorded_7d"];
const sourceFields=["source_id","latest_status","known_attempts","successful_attempts","failed_attempts","unconfirmed_runs","last_success_at","last_failure_at","consecutive_failures","failure_streak_lower_bound","recovery_events_in_window"];
const alertFields=["alert_key","code","scope","state","severity","reason","activation_count","first_detected_at","last_observed_at","last_changed_at"];
const pick=numbers;
// NI23 audit exposes existing PostgreSQL timestamp columns as Date instances.
// Normalize only these three typed values at the JSON boundary; the shared contract
// continues to enforce canonical syntax, ordering, and the observation cutoff.
const alertDateFields=["first_detected_at","last_observed_at","last_changed_at"];
function projectAlert(row){
 const alert=pick(row,alertFields);
 for(const field of alertDateFields){
  const value=alert[field];
  if(value instanceof Date){
   if(!Number.isFinite(value.getTime()))throw Error("NI24_INVALID_DASHBOARD");
   alert[field]=value.toISOString();
  }
 }
 return alert;
}

export async function readReliabilityDashboard(pool,firmValue,{monitor=monitorAlerts,inventoryReader=readInventory,historyReader=readHistory,policy=parsePolicy(process.env)}={}){
 const firmId=explicitFirm(firmValue);let inventory,history;
 const a=await monitor(pool,{mode:"audit",firmId,probe:false,policy,failOnCritical:false},{
  readInventory:async(db,firm)=>{if(firm!==firmId)throw Error("scope");inventory=await inventoryReader(db,firm);return inventory;},
  readHistory:async(db,firm)=>{if(firm!==firmId)throw Error("scope");history=await historyReader(db,firm);return history;},
  probeFeeds:()=>{throw Error("probes prohibited")}
 });
 if(a?.ok!==true||a.mode!=="audit"||a.status!=="alert_audit_complete"||a.read_only_transaction_confirmed!==true||a.inventory_history_read_only!==true||
  a.database_writes!==0||a.alert_records_written!==0||a.provider_requests!==0||a.transitions_applied!==false||a.observations?.probe_sources!==null||
  history?.ok!==true||history.read_only_transaction_confirmed!==true||history.database_writes!==0||!inventory||a.alerts?.length>MAX_ALERTS)throw Error("NI24_AUDIT_UNAVAILABLE");
 const payload={schema:"ni24-reliability-dashboard-v1",ok:true,as_of:a.as_of,read_only:true,source_probes_performed:false,
  health:a.health,stored_state:pick(a.stored_state,totals),projected_state:pick(a.projected_state,totals),
  policy:pick(a.policy,["consecutive_failures_critical","confirmed_success_max_age_hours"]),
  inventory:{...pick(inventory.inventory,observations),dedupe_index_verified:inventory.indexValid},
  run_window_per_kind:history.run_window_per_kind,
  runs:Object.fromEntries(["news","fec"].map(k=>[k,pick(history.inventory[k],runCounts)])),
  sources:a.observations.ingestion_sources.map(s=>pick(s,sourceFields)),
  alerts:a.alerts.map(projectAlert),
  active_conditions:a.active_conditions.map(r=>pick(r,["alert_key","severity","reason"])),
  unknown_conditions:[...a.unknown_conditions],
  retained_active_unobserved:[...a.retained_active_unobserved]};
 return validateReliabilityDashboard(payload);
}

// One outstanding audit per process. NI23 holds an outer connection and takes additional
// read snapshots; do not permit browser refresh storms to exhaust the pool.
export function createReliabilityDashboardHandler(pool,read=readReliabilityDashboard){
 let busy=false;
 return async(req,res)=>{
  res.set("Cache-Control","private, no-store");
  if(!req.user)return res.status(401).json({ok:false,code:"NI24_AUTH_REQUIRED"});
  const cap=directoryCapabilities(req);
  if(!cap.all_signals||!cap.news_narratives||!cap.import_news)return res.status(403).json({ok:false,code:"NI24_ACCESS_REQUIRED"});
  let firm;
  try{firm=explicitFirm(req.user.firm_id);}catch{return res.status(403).json({ok:false,code:"NI24_FIRM_REQUIRED"});}
  if(Object.keys(req.query??{}).length||req.body!=null&&Object.keys(req.body).length)return res.status(400).json({ok:false,code:"NI24_QUERY_NOT_ALLOWED"});
  if(busy){res.set("Retry-After","15");return res.status(429).json({ok:false,code:"NI24_BUSY"});}
  busy=true;
  try{return res.json(await read(pool,firm));}
  catch{return res.status(503).json({ok:false,code:"NI24_RELIABILITY_UNAVAILABLE"});}
  finally{busy=false;}
 };
}
