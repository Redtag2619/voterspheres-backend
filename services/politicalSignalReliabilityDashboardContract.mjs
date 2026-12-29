// Identical pure response contract is used by the server and browser.
export const SOURCE_IDS=Object.freeze(["national_elections","senate_races","governor_races","campaign_finance","fec_candidate_records"]);
const sourceStatuses=new Set(["completed","no_source_items","import_complete","no_new_records","no_source_rows","source_failed","write_failed","partial_failure","source_or_write_failed","source_unavailable","running","execution_unconfirmed","no_history"]);
const fail=()=>{throw Error("NI24_INVALID_DASHBOARD")};
const obj=v=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const count=v=>Number.isSafeInteger(v)&&v>=0;
const boolean=v=>typeof v==="boolean";
const time=v=>typeof v==="string"&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const key=v=>typeof v==="string"&&/^[A-Z0-9_]{1,55}:[a-z_]{1,30}$/.test(v);
const reason=v=>typeof v==="string"&&/^[A-Za-z0-9_]{1,80}$/.test(v);
const unique=(a,f)=>new Set(a.map(f)).size===a.length;
const seq=(a,max)=>Array.isArray(a)&&a.length<=max;
const counts=(v,k)=>obj(v)&&k.every(x=>count(v[x]));
const summary=v=>counts(v,["active","critical","warning","resolved"])&&v.active===v.critical+v.warning&&v.active+v.resolved<=100;
const sev=x=>["critical","warning"].includes(x);
export function validateReliabilityDashboard(d){
 if(!obj(d)||d.schema!=="ni24-reliability-dashboard-v1"||d.ok!==true||d.read_only!==true||d.source_probes_performed!==false||!time(d.as_of)||
 !summary(d.stored_state)||!summary(d.projected_state)||d.health!==(d.projected_state.critical?"critical":d.projected_state.warning?"warning":"no_active_alerts"))fail();
 if(!counts(d.policy,["consecutive_failures_critical","confirmed_success_max_age_hours"])||d.policy.consecutive_failures_critical<2||d.policy.consecutive_failures_critical>20||d.policy.confirmed_success_max_age_hours<1||d.policy.confirmed_success_max_age_hours>720)fail();
 const i=d.inventory;
 if(!counts(i,["total","news","non_news","fec_or_fundraising","source_groups","news_recorded_72h","news_recorded_7d","fec_recorded_7d"])||!boolean(i.dedupe_index_verified)||i.total!==i.news+i.non_news||i.fec_or_fundraising>i.non_news||i.source_groups>i.total||i.news_recorded_72h>i.news_recorded_7d||i.news_recorded_7d>i.news||i.fec_recorded_7d>i.fec_or_fundraising)fail();
 if(d.run_window_per_kind!==100||!obj(d.runs))fail();
 for(const k of ["news","fec"]){
  const r=d.runs[k];
  if(!counts(r,["runs_in_window","running_or_interrupted","unconfirmed_terminal_runs","successful_runs","failed_runs"])||!boolean(r.history_truncated)||r.runs_in_window>d.run_window_per_kind||r.runs_in_window!==r.running_or_interrupted+r.unconfirmed_terminal_runs+r.successful_runs+r.failed_runs)fail();
 }
 if(!Array.isArray(d.sources)||d.sources.length!==SOURCE_IDS.length)fail();
 for(const [n,s] of d.sources.entries()){
  if(!obj(s)||s.source_id!==SOURCE_IDS[n]||!sourceStatuses.has(s.latest_status)||!counts(s,["known_attempts","successful_attempts","failed_attempts","unconfirmed_runs","recovery_events_in_window"])||s.known_attempts!==s.successful_attempts+s.failed_attempts||s.known_attempts+s.unconfirmed_runs>100||
   !boolean(s.failure_streak_lower_bound)||s.consecutive_failures!==null&&(!count(s.consecutive_failures)||s.consecutive_failures>s.failed_attempts)||
   (s.last_success_at!==null&&(!time(s.last_success_at)||s.last_success_at>d.as_of))||(s.last_failure_at!==null&&(!time(s.last_failure_at)||s.last_failure_at>d.as_of))||
   (s.successful_attempts>0)!==(s.last_success_at!==null)||(s.failed_attempts>0)!==(s.last_failure_at!==null)||s.recovery_events_in_window>s.successful_attempts)fail();
 }
 if(!seq(d.alerts,100)||!seq(d.active_conditions,100)||!seq(d.unknown_conditions,100)||!seq(d.retained_active_unobserved,100))fail();
 for(const a of d.alerts)if(!obj(a)||!key(a.alert_key)||a.alert_key!==a.code+":"+a.scope||!["active","resolved"].includes(a.state)||!sev(a.severity)||!reason(a.reason)||!count(a.activation_count)||a.activation_count<1||
 !time(a.first_detected_at)||!time(a.last_observed_at)||!time(a.last_changed_at)||a.first_detected_at>a.last_changed_at||a.last_changed_at>a.last_observed_at||a.last_observed_at>d.as_of)fail();
 for(const a of d.active_conditions)if(!obj(a)||!key(a.alert_key)||!sev(a.severity)||!reason(a.reason))fail();
 if(!d.unknown_conditions.every(key)||!d.retained_active_unobserved.every(key)||!unique(d.alerts,x=>x.alert_key)||!unique(d.active_conditions,x=>x.alert_key)||!unique(d.unknown_conditions,x=>x)||!unique(d.retained_active_unobserved,x=>x))fail();
 const active=d.alerts.filter(a=>a.state==="active"),critical=active.filter(a=>a.severity==="critical").length;
 if(active.length!==d.stored_state.active||critical!==d.stored_state.critical||d.alerts.length-active.length!==d.stored_state.resolved)fail();
 const unknown=new Set(d.unknown_conditions),observed=new Set(d.active_conditions.map(a=>a.alert_key));
 const retained=active.filter(a=>unknown.has(a.alert_key));
 if(d.active_conditions.some(a=>unknown.has(a.alert_key))||retained.length!==d.retained_active_unobserved.length||retained.some(a=>!d.retained_active_unobserved.includes(a.alert_key)))fail();
 const projectedCritical=d.active_conditions.filter(a=>a.severity==="critical").length+retained.filter(a=>a.severity==="critical").length;
 const projectedResolved=d.alerts.filter(a=>!observed.has(a.alert_key)&&!(a.state==="active"&&unknown.has(a.alert_key))).length;
 if(d.projected_state.active!==d.active_conditions.length+retained.length||d.projected_state.critical!==projectedCritical||d.projected_state.resolved!==projectedResolved)fail();
 return d;
}
