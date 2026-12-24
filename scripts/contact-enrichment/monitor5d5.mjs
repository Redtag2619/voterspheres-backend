/** Phase 5D.5: scheduled operational monitoring, isolated append-only history. Schema patch 5D.5.1. */
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {repositoryDependencies} from './coverage5b.mjs';
import {loadBaseline,sha,MONITOR_BASELINE_SHA256} from './monitor5d1.mjs';
import {run as healthRun,processExit,PRODUCTION_PINS} from './monitor5d4.mjs';

export const PRIOR_OPERATIONAL_SHA256='95a84aa5aee50aca839bf93c279a7e03b926f10bc3a60b350ea7af12d332ec76';
export const HISTORY_SCHEMA='vs_vendor_monitor_5d5';
export const SCHEMA_COMPATIBILITY_PATCH='5D.5.1';
export const MAX_INCIDENTS=256,MAX_HISTORY=100,ESCALATE_AFTER=3,STALE_AFTER_HOURS=30;
const MAX_BYTES=262144;
const KNOWN=[
 {origin:'5D.2',severity:'warning',code:'EXCLUDED_ROW_UNMATCHABLE_VALUE_REVIEW_REQUIRED',nonblank_unmatchable_rows_by_signal:{external_id:0,normalized_name:0,website_host:2,phone:0,email:0}},
 {origin:'5D.3',severity:'warning',code:'EXCLUDED_WEBSITE_REVIEW_REQUIRED',rows:2}
];
const FAILURE_CODES=new Set(['PRIOR_MONITOR_REPLAY_FAILED','PRIOR_REPORT_DIGEST_INVALID','CROSS_MONITOR_FINGERPRINT_MISMATCH','CROSS_MONITOR_RECONCILIATION_FAILED','PRIVATE_QUEUE_NOT_ALLOWED','UNEXPECTED_VENDOR_SCHEMA','READ_ONLY_ROLLBACK_UNCONFIRMED','READ_ONLY_DATABASE_QUERY_FAILED','UNRECOGNIZED_ALERT_SEVERITY','VENDOR_MONITOR_EXECUTION_FAILED','INVALID_OPERATIONAL_REPORT']);
const isHex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const isCode=v=>typeof v==='string'&&/^[A-Z][A-Z0-9_]{1,95}$/.test(v);
const isInt=v=>Number.isSafeInteger(v)&&v>=0;
const isUuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const isTime=v=>typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v));
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const clone=v=>structuredClone(v);
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const same=(a,b)=>sha(a)===sha(b);
class Stop extends Error{constructor(code){super(code);this.code=code;}}
const check=(v,code)=>{if(!v)throw new Stop(code);};
const zero=()=>({vendor_records_changed:0,fields_written:0,existing_vendor_records_changed:0,records_inserted:0,records_deleted:0,records_merged:0,
 opportunities_changed:0,fec_records_changed:0,external_requests:0,contact_delivery_verified:false,source_quality_independently_verified:false,
 independent_fec_or_opportunity_table_audit:false,outreach_authorized:false,automatic_correction:false,auto_rebaseline:false,scheduler_configured:false,
 notifications_sent_by_script:0});
const policy=()=>({version:1,history_schema:HISTORY_SCHEMA,schema_compatibility_patch:SCHEMA_COMPATIBILITY_PATCH,history_storage:'explicit dedicated PostgreSQL history connection, append only',vendor_access:'Phase 5D.4 read-only transaction',
 schedule_recommendation_utc:'15 12 * * *',schedule_installed:false,warning_escalation_after_consecutive_complete_observations:ESCALATE_AFTER,
 stale_history_after_hours:STALE_AFTER_HOURS,known_warning_tolerance:'requires exact prior 5D.4 operational digest and upstream tolerance eligibility',
 alert_delivery:'structured logs and process exit; optional Render service failure notifications configured by operator',
 deduplication_scope:'incident ledger events, not Render notification delivery',automatic_incident_resolution:false,history_integrity:'SHA-256 checksums and adjacent chain links, not cryptographic authentication',
 history_retention:'append-only; no automatic deletion',aggregate_only:true});
export function options(args){
 if(!args.length||args.length===1&&args[0]==='--preview')return {mode:'preview'};
 if(args.length===1&&['--help','--baseline','--run','--history-check'].includes(args[0]))return {mode:args[0].slice(2)};
 if(args.length===2&&args.includes('--init-history')&&args.includes('--confirm-history-init'))return {mode:'init-history'};
 if(args.length===1&&/^--history=(?:[1-9]|[1-9][0-9]|100)$/.test(args[0]))return {mode:'history',limit:Number(args[0].slice(10))};
 throw new Stop('UNSUPPORTED_OPERATION');
}
export function offlineBaseline(b){
 return {ok:true,phase:'5D.5',mode:'offline policy and reference inspection',status:'baseline_pin_validated',policy:policy(),baseline_sha256:sha(b),
  expected_operational_health_sha256:PRIOR_OPERATIONAL_SHA256,expected_upstream_fingerprints:PRODUCTION_PINS,
  baseline_coverage:b.coverage,expected_resources:b.coverage.total,expected_rows:b.total_vendor_rows_scanned,expected_excluded_rows:b.excluded_rows,
  vendor_database_connections:0,history_database_connections:0,history_rows_inserted:0,history_schema_created:false,...zero()};
}
function incidentFrom(origin,code,detail,severity,known=false,dimensions=[]){
 return {incident_id:sha([origin,code,dimensions]),origin,code,severity,known_exception:known,detail_sha256:sha(detail)};
}
function validCount(v){return isInt(v)?v:null;}
export function failureObservation(error){
 const code=FAILURE_CODES.has(error?.code)?error.code:'VENDOR_MONITOR_EXECUTION_FAILED';
 return {operational_health_sha256:null,monitor_status:'monitor_failed',severity:'critical',analysis_complete:false,baseline_verified:false,
  known_exception_only:false,strict_exit_code:1,scheduled_exit_code:1,summary:null,observed_incidents:[incidentFrom('5D.5',code,{code},'critical')]};
}
export function observation(report,expected=PRIOR_OPERATIONAL_SHA256){
 try{
  const {operational_health_sha256:d,checked_at,...body}=report;
  check(isHex(d)&&sha(body)===d&&report.phase==='5D.4'&&Array.isArray(report.alerts)&&report.alerts.length<=MAX_INCIDENTS&&
   ['none','warning','critical'].includes(report.severity)&&[0,2].includes(report.exit_code)&&typeof report.ok==='boolean'&&
   typeof report.analysis_complete==='boolean'&&typeof report.live_baseline_verified==='boolean','INVALID_OPERATIONAL_REPORT');
  const allowed=['operational_healthy','known_excluded_review_required','operational_review_required','critical_review_required','inventory_scope_invalid'];
  check(allowed.includes(report.status),'INVALID_OPERATIONAL_REPORT');
  const digestMatches=d===expected;
  let alerts=report.alerts;
  const knownPair=KNOWN.every(k=>alerts.some(a=>same(a,k)));
  const exactKnown=report.ok&&report.analysis_complete&&report.live_baseline_verified&&report.all_prior_fingerprints_match&&
   report.known_excluded_exception_only===true&&report.warning_tolerance_eligible===true&&processExit(report,true)===0&&
   report.status==='known_excluded_review_required'&&same(alerts,KNOWN)&&digestMatches;
  const incidents=[];
  // Group the two overlapping observed warning payloads; do not tolerate them on a drifted snapshot.
  if(knownPair){
   incidents.push(incidentFrom('5D.5','EXCLUDED_WEBSITE_REVIEW',KNOWN,'warning',exactKnown));
   alerts=alerts.filter(a=>!KNOWN.some(k=>same(a,k)));
  }
  const groups=new Map();
  for(const a of alerts){
   check(object(a)&&['5D.1','5D.2','5D.3','5D.4'].includes(a.origin)&&isCode(a.code)&&['warning','critical'].includes(a.severity),'INVALID_OPERATIONAL_REPORT');
   // Stable identity based on hashed structured dimensions. Only fixed codes, origin and digests are stored.
   const dim=[a.scope??null,a.group??null,a.metric??null],key=sha([a.origin,a.code,dim]);
   const g=groups.get(key)??{origin:a.origin,code:a.code,dim,details:[],severity:'warning'};
   g.details.push(sha(a));if(a.severity==='critical')g.severity='critical';groups.set(key,g);
  }
  for(const g of groups.values())incidents.push(incidentFrom(g.origin,g.code,g.details.sort(cmp),g.severity,false,g.dim));
  if(report.live_baseline_verified&&!digestMatches)incidents.push(incidentFrom('5D.5','PRIOR_OPERATIONAL_PIN_MISMATCH',{actual:d,expected},'critical'));
  if(!report.analysis_complete&&!incidents.some(x=>x.severity==='critical'))incidents.push(incidentFrom('5D.5','OPERATIONAL_ANALYSIS_INCOMPLETE',{status:report.status},'critical'));
  if(report.exit_code===2&&!incidents.length)incidents.push(incidentFrom('5D.5','UNCLASSIFIED_REVIEW_REQUIRED',{status:report.status},'critical'));
  const critical=report.severity==='critical'||incidents.some(x=>x.severity==='critical');
  const severity=critical?'critical':incidents.length?'warning':'none';
  check(incidents.length<=MAX_INCIDENTS,'INVALID_OPERATIONAL_REPORT');
  const c=report.coverage?.current,q=report.review_queue?.current,w=report.website_review?.directory,p=report.provenance_review?.directory;
  const summary={resources:validCount(report.resources_preserved),phone:validCount(c?.phone),email:validCount(c?.email),both:validCount(c?.both),
   at_least_one:validCount(c?.at_least_one),neither:validCount(c?.neither),missing_contact_fields:validCount(report.remaining_missing_contact_fields),
   duplicate_candidate_pairs:validCount(report.duplicate_candidate_pairs),website_syntax_accepted:validCount(w?.syntax_accepted_rows),
   provenance_syntax_accepted:validCount(p?.syntax_accepted_fields),directory_review_rows:validCount(q?.directory_rows),excluded_review_rows:validCount(q?.excluded_rows),
   queue_sha256:isHex(report.review_queue?.queue_sha256)?report.review_queue.queue_sha256:null,
   upstream_alert_counts:{critical:validCount(report.alert_counts?.critical),warning:validCount(report.alert_counts?.warning)}};
  return {operational_health_sha256:d,monitor_status:report.status,severity,analysis_complete:report.analysis_complete,
   baseline_verified:report.live_baseline_verified,known_exception_only:!!exactKnown,strict_exit_code:report.exit_code,
   scheduled_exit_code:exactKnown||report.exit_code===0&&severity==='none'&&report.analysis_complete?0:2,summary,
   observed_incidents:incidents.sort((a,b)=>cmp(a.incident_id,b.incident_id))};
 }catch{return failureObservation(new Stop('INVALID_OPERATIONAL_REPORT'));}
}
const event=(kind,incident)=>({kind,incident_id:incident.incident_id,code:incident.code,origin:incident.origin,severity:incident.escalated?'critical':incident.severity,known_exception:incident.known_exception});
/** A failure/incomplete scan cannot clear an unobserved alert. Complete scans can close observations, not adjudicate issues. */
export function transition(previous,obs,now){
 const prior=new Map((previous??[]).map(x=>[x.incident_id,x])),active=[],events=[];
 for(const x of obs.observed_incidents){
  const old=prior.get(x.incident_id);prior.delete(x.incident_id);
  const unchanged=old&&old.detail_sha256===x.detail_sha256&&old.severity===x.severity&&old.known_exception===x.known_exception;
  const gap=old?.observation_state==='unconfirmed';
  const consecutive=x.severity==='warning'&&!x.known_exception&&obs.analysis_complete?(unchanged&&!gap?old.consecutive_complete_observations+1:1):0;
  const escalated=x.severity==='warning'&&!x.known_exception&&(consecutive>=ESCALATE_AFTER||!!(unchanged&&old.escalated));
  const v={...x,first_seen_at:old?.first_seen_at??now,last_seen_at:now,occurrences:(old?.occurrences??0)+1,
   consecutive_complete_observations:consecutive,escalated,observation_state:'observed'};
  active.push(v);
  if(!old)events.push(event('opened',v));
  else if(!unchanged)events.push(event('changed',v));
  if(escalated&&!old?.escalated)events.push(event('escalated',v));
 }
 for(const x of prior.values()){
  // A successful scan that is complete may report a previously observed issue absent.
  // An execution-failure incident is cleared only on a complete subsequent observation.
  if(obs.analysis_complete)events.push(event('not_observed_in_complete_scan',x));
  else active.push({...x,observation_state:'unconfirmed',consecutive_complete_observations:0});
 }
 check(active.length<=MAX_INCIDENTS&&events.length<=MAX_INCIDENTS*3,'INCIDENT_LIMIT_EXCEEDED');
 active.sort((a,b)=>cmp(a.incident_id,b.incident_id));events.sort((a,b)=>cmp(a.incident_id,b.incident_id)||cmp(a.kind,b.kind));
 return {active,events,repeat_observations_suppressed:Math.max(0,obs.observed_incidents.filter(x=>!(events.some(e=>e.incident_id===x.incident_id))).length)};
}
const obsKeys=['operational_health_sha256','monitor_status','severity','analysis_complete','baseline_verified','known_exception_only','strict_exit_code','scheduled_exit_code','summary','observed_incidents'];
function validIncident(x,active=false){
 return object(x)&&isHex(x.incident_id)&&isHex(x.detail_sha256)&&isCode(x.code)&&['5D.1','5D.2','5D.3','5D.4','5D.5'].includes(x.origin)&&
 ['warning','critical'].includes(x.severity)&&typeof x.known_exception==='boolean'&&(!active||(
 isTime(x.first_seen_at)&&isTime(x.last_seen_at)&&isInt(x.occurrences)&&x.occurrences>=1&&isInt(x.consecutive_complete_observations)&&
 typeof x.escalated==='boolean'&&['observed','unconfirmed'].includes(x.observation_state)));
}
const expectedKeys=(v,keys)=>object(v)&&same(Object.keys(v).sort(cmp),[...keys].sort(cmp));
const INCIDENT_KEYS=['incident_id','origin','code','severity','known_exception','detail_sha256'];
const ACTIVE_KEYS=[...INCIDENT_KEYS,'first_seen_at','last_seen_at','occurrences','consecutive_complete_observations','escalated','observation_state'];
const EVENT_KEYS=['kind','incident_id','code','origin','severity','known_exception'];
const SUMMARY_KEYS=['resources','phone','email','both','at_least_one','neither','missing_contact_fields','duplicate_candidate_pairs','website_syntax_accepted','provenance_syntax_accepted','directory_review_rows','excluded_review_rows','queue_sha256','upstream_alert_counts'];
const statuses=['monitor_failed','operational_healthy','known_excluded_review_required','operational_review_required','critical_review_required','inventory_scope_invalid'];
function validSummary(s){
 return s===null||expectedKeys(s,SUMMARY_KEYS)&&SUMMARY_KEYS.filter(k=>!['queue_sha256','upstream_alert_counts'].includes(k)).every(k=>s[k]===null||isInt(s[k]))&&
  (s.queue_sha256===null||isHex(s.queue_sha256))&&expectedKeys(s.upstream_alert_counts,['critical','warning'])&&Object.values(s.upstream_alert_counts).every(n=>n===null||isInt(n));
}
function validObservation(o){
 return expectedKeys(o,obsKeys)&&(o.operational_health_sha256===null||isHex(o.operational_health_sha256))&&statuses.includes(o.monitor_status)&&
 ['none','warning','critical'].includes(o.severity)&&['analysis_complete','baseline_verified','known_exception_only'].every(k=>typeof o[k]==='boolean')&&
 [0,1,2].includes(o.strict_exit_code)&&[0,1,2].includes(o.scheduled_exit_code)&&validSummary(o.summary)&&Array.isArray(o.observed_incidents)&&
 o.observed_incidents.length<=MAX_INCIDENTS&&o.observed_incidents.every(x=>expectedKeys(x,INCIDENT_KEYS)&&validIncident(x))&&
 new Set(o.observed_incidents.map(x=>x.incident_id)).size===o.observed_incidents.length;
}
export function makeRecord(previous,obs,now,id=randomUUID()){
 if(previous)validateRecord(previous);
 check(validObservation(obs)&&isTime(now)&&isUuid(id),'INVALID_HISTORY_RECORD');
 if(previous)check(Date.parse(now)>=Date.parse(previous.observed_at),'HISTORY_CLOCK_REGRESSION');
 const sequence=(previous?.sequence??0)+1;
 const result=transition(previous?.active_incidents??[],obs,now);
 const body={version:1,sequence,run_id:id,observed_at:now,previous_record_sha256:previous?.record_sha256??null,observation:clone(obs),
  active_incidents:result.active,incident_events:result.events,repeat_observations_suppressed:result.repeat_observations_suppressed,
  effective_severity:result.active.some(x=>x.severity==='critical'||x.escalated)?'critical':result.active.length?'warning':'none',
  scheduled_exit_code:obs.scheduled_exit_code};
 const record={...body,record_sha256:sha(body)};validateRecord(record);return record;
}
export function validateRecord(r){
 check(expectedKeys(r,['version','sequence','run_id','observed_at','previous_record_sha256','observation','active_incidents','incident_events','repeat_observations_suppressed','effective_severity','scheduled_exit_code','record_sha256'])&&
  r.version===1&&isInt(r.sequence)&&r.sequence>=1&&isUuid(r.run_id)&&isTime(r.observed_at)&&
  (r.sequence===1?r.previous_record_sha256===null:isHex(r.previous_record_sha256))&&validObservation(r.observation)&&
  Array.isArray(r.active_incidents)&&r.active_incidents.length<=MAX_INCIDENTS&&r.active_incidents.every(x=>expectedKeys(x,ACTIVE_KEYS)&&validIncident(x,true))&&
  new Set(r.active_incidents.map(x=>x.incident_id)).size===r.active_incidents.length&&
  Array.isArray(r.incident_events)&&r.incident_events.length<=MAX_INCIDENTS*3&&r.incident_events.every(x=>expectedKeys(x,EVENT_KEYS)&&
   ['opened','changed','escalated','not_observed_in_complete_scan'].includes(x.kind)&&isHex(x.incident_id)&&isCode(x.code)&&['5D.1','5D.2','5D.3','5D.4','5D.5'].includes(x.origin)&&['warning','critical'].includes(x.severity)&&typeof x.known_exception==='boolean')&&
  isInt(r.repeat_observations_suppressed)&&['warning','critical','none'].includes(r.effective_severity)&&r.scheduled_exit_code===r.observation.scheduled_exit_code&&isHex(r.record_sha256),'INVALID_HISTORY_RECORD');
 const {record_sha256,...body}=r;check(sha(body)===record_sha256,'HISTORY_DIGEST_MISMATCH');
 check(Buffer.byteLength(JSON.stringify(r),'utf8')<=MAX_BYTES/2,'HISTORY_RECORD_LIMIT_EXCEEDED');
 return r;
}

/** Every history query is fixed and qualified. The dedicated store may not contain operational tables. */
export const HISTORY_SQL=Object.freeze({
 begin:'BEGIN',readBegin:'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',commit:'COMMIT',rollback:'ROLLBACK',
 statement:"SET LOCAL statement_timeout='15s'",lockTimeout:"SET LOCAL lock_timeout='3s'",idle:"SET LOCAL idle_in_transaction_session_timeout='30s'",searchPath:'SET LOCAL search_path TO pg_catalog',
 guard:"SELECT (pg_catalog.to_regclass('public.vendors') IS NOT NULL OR pg_catalog.to_regclass('public.candidates') IS NOT NULL OR pg_catalog.to_regclass('public.fec_candidates') IS NOT NULL OR pg_catalog.to_regclass('public.opportunities') IS NOT NULL) AS operational_tables_present",
 schemaExists:"SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname='vs_vendor_monitor_5d5') AS present",
 createSchema:'CREATE SCHEMA vs_vendor_monitor_5d5',
 createTable:'CREATE TABLE vs_vendor_monitor_5d5.runs (run_seq bigint NOT NULL PRIMARY KEY, payload jsonb NOT NULL)',
 lock:'SELECT pg_catalog.pg_try_advisory_lock(50505, 545450) AS acquired',
 unlock:'SELECT pg_catalog.pg_advisory_unlock(50505, 545450) AS released',
 tableLock:'LOCK TABLE vs_vendor_monitor_5d5.runs IN SHARE ROW EXCLUSIVE MODE',
 gate:`SELECT pg_catalog.current_setting('server_version_num')::int AS server_version_num, c.relkind, c.relpersistence, c.relrowsecurity, c.relforcerowsecurity, c.relispartition,
  (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('name',a.attname,'type',pg_catalog.format_type(a.atttypid,a.atttypmod),'not_null',a.attnotnull,'has_default',a.atthasdef,'generated',a.attgenerated,'identity',a.attidentity) ORDER BY a.attnum)
   FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns,
  (SELECT count(*)::int FROM pg_catalog.pg_trigger WHERE tgrelid=c.oid) AS triggers,
  (SELECT count(*)::int FROM pg_catalog.pg_rewrite WHERE ev_class=c.oid) AS rules,
  (SELECT count(*)::int FROM pg_catalog.pg_inherits WHERE inhrelid=c.oid OR inhparent=c.oid) AS inheritance,
  (SELECT count(*)::int FROM pg_catalog.pg_constraint WHERE conrelid=c.oid OR confrelid=c.oid) AS constraints,
  (SELECT count(*)::int FROM pg_catalog.pg_constraint k WHERE k.conrelid=c.oid AND k.contype='p' AND k.conkey=ARRAY[1]::smallint[] AND k.convalidated
    AND k.conislocal AND k.coninhcount=0 AND NOT k.condeferrable AND NOT k.condeferred AND COALESCE((pg_catalog.to_jsonb(k)->>'conenforced')::boolean,true)) AS primary_keys,
  (SELECT count(*)::int FROM pg_catalog.pg_constraint k WHERE k.conrelid=c.oid AND k.contype='n' AND k.conkey=ARRAY[1]::smallint[] AND k.convalidated
    AND k.conislocal AND k.coninhcount=0 AND NOT k.condeferrable AND NOT k.condeferred AND COALESCE((pg_catalog.to_jsonb(k)->>'conenforced')::boolean,false)) AS not_null_run_seq,
  (SELECT count(*)::int FROM pg_catalog.pg_constraint k WHERE k.conrelid=c.oid AND k.contype='n' AND k.conkey=ARRAY[2]::smallint[] AND k.convalidated
    AND k.conislocal AND k.coninhcount=0 AND NOT k.condeferrable AND NOT k.condeferred AND COALESCE((pg_catalog.to_jsonb(k)->>'conenforced')::boolean,false)) AS not_null_payload,
  (SELECT count(*)::int FROM pg_catalog.pg_index WHERE indrelid=c.oid) AS indexes,
  (SELECT count(*)::int FROM pg_catalog.pg_index WHERE indrelid=c.oid AND indisprimary AND indisunique AND indisvalid AND indisready AND indnatts=1 AND indexprs IS NULL AND indpred IS NULL) AS valid_primary_indexes
 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='vs_vendor_monitor_5d5' AND c.relname='runs'`,
 recent:"SELECT run_seq::text, CASE WHEN pg_catalog.octet_length(payload::text)<=262144 THEN payload ELSE NULL END AS payload FROM vs_vendor_monitor_5d5.runs ORDER BY run_seq DESC LIMIT $1",
 insert:'INSERT INTO vs_vendor_monitor_5d5.runs (run_seq,payload) VALUES ($1,$2::jsonb) RETURNING run_seq::text'
});
const EXPECTED_COLUMNS=[
 {name:'run_seq',type:'bigint',not_null:true,has_default:false,generated:'',identity:''},
 {name:'payload',type:'jsonb',not_null:true,has_default:false,generated:'',identity:''}
];
async function setup(c){for(const q of [HISTORY_SQL.statement,HISTORY_SQL.lockTimeout,HISTORY_SQL.idle,HISTORY_SQL.searchPath])await c.query(q);}
async function dedicated(c){
 const r=await c.query(HISTORY_SQL.guard);check(r.rows?.length===1&&r.rows[0].operational_tables_present===false,'HISTORY_DATABASE_NOT_ISOLATED');
}
// PostgreSQL 18 moved table NOT NULL constraints into pg_constraint. Accept only
// the exactly corresponding validated, enforced entries on the two reviewed columns.
// Older supported catalogs store NOT NULL on pg_attribute only. Unknown layouts stop.
export function historyCatalogDiagnostics(rows){
 const g=Array.isArray(rows)&&rows.length===1&&object(rows[0])?rows[0]:null;
 const v=g&&isInt(g.server_version_num)?g.server_version_num:null;
 const legacy=v!==null&&v>=120000&&v<180000;
 const modern=v!==null&&v>=180000&&v<190000;
 const n=key=>g&&isInt(g[key])?g[key]:null;
 const d={server_version_num:v,expected_catalog_layout:legacy?'legacy_attribute_not_null':modern?'postgres18_explicit_not_null':'unsupported_or_missing',
  table_found:!!g,regular_persistent_table:!!g&&g.relkind==='r'&&g.relpersistence==='p',
  no_row_security_or_partition:!!g&&g.relrowsecurity===false&&g.relforcerowsecurity===false&&g.relispartition===false,
  columns_match:!!g&&Array.isArray(g.columns)&&same(g.columns,EXPECTED_COLUMNS),
  triggers:n('triggers'),rules:n('rules'),inheritance:n('inheritance'),constraints:n('constraints'),primary_keys:n('primary_keys'),
  not_null_run_seq:n('not_null_run_seq'),not_null_payload:n('not_null_payload'),indexes:n('indexes'),valid_primary_indexes:n('valid_primary_indexes')};
 const layout=(legacy&&d.constraints===1&&d.not_null_run_seq===0&&d.not_null_payload===0)||
   (modern&&d.constraints===3&&d.not_null_run_seq===1&&d.not_null_payload===1);
 return {...d,constraints_match:!!layout&&d.primary_keys===1,schema_compatible:d.regular_persistent_table&&d.no_row_security_or_partition&&d.columns_match&&
   d.triggers===0&&d.rules===0&&d.inheritance===0&&d.indexes===1&&d.valid_primary_indexes===1&&!!layout&&d.primary_keys===1};
}
async function gate(c){
 const r=await c.query(HISTORY_SQL.gate), diagnostic=historyCatalogDiagnostics(r.rows);
 if(!diagnostic.schema_compatible){
  const e=new Stop('HISTORY_SCHEMA_MISSING_OR_UNSAFE');
  e.catalog_diagnostic=diagnostic;
  throw e;
 }
}
async function rollback(c){try{await c.query(HISTORY_SQL.rollback);}catch{throw new Stop('HISTORY_ROLLBACK_UNCONFIRMED');}}
async function readTransaction(c,fn){
 let begun=false;
 try{await c.query(HISTORY_SQL.readBegin);begun=true;await setup(c);await dedicated(c);await gate(c);const r=await fn();return r;}
 catch(e){throw e instanceof Stop?e:new Stop('HISTORY_READ_FAILED');}
 finally{if(begun)await rollback(c);}
}
async function writeTransaction(c,fn){
 let begun=false,committing=false;
 try{await c.query(HISTORY_SQL.begin);begun=true;await setup(c);await dedicated(c);const r=await fn();committing=true;await c.query(HISTORY_SQL.commit);begun=false;return r;}
 catch(e){
  if(begun)await rollback(c);
  if(committing)throw new Stop('HISTORY_COMMIT_UNCONFIRMED');
  throw e instanceof Stop?e:new Stop('HISTORY_WRITE_FAILED');
 }
}
export async function initHistory(c){
 return writeTransaction(c,async()=>{
  const r=await c.query(HISTORY_SQL.schemaExists);check(r.rows?.length===1&&typeof r.rows[0].present==='boolean','HISTORY_SCHEMA_CHECK_FAILED');
  const created=!r.rows[0].present;
  if(created){await c.query(HISTORY_SQL.createSchema);await c.query(HISTORY_SQL.createTable);}
  await gate(c);return {schema_created:created};
 });
}
export async function checkHistory(c){
 return readTransaction(c,()=>Promise.resolve({schema_compatible:true}));
}
function verifyRow(row){
 check(object(row)&&typeof row.run_seq==='string'&&/^\d{1,16}$/.test(row.run_seq),'INVALID_HISTORY_ROW');
 const r=validateRecord(row.payload);check(String(r.sequence)===row.run_seq,'HISTORY_SEQUENCE_MISMATCH');return r;
}
export async function append(c,obs,now,id){
 return writeTransaction(c,async()=>{
  await c.query(HISTORY_SQL.tableLock);await gate(c);
  const prior=await c.query(HISTORY_SQL.recent,[2]);
  check(Array.isArray(prior.rows)&&prior.rows.length<=2,'INVALID_HISTORY_ROW');
  const previous=prior.rows.length?verifyRow(prior.rows[0]):null;
  if(previous?.sequence>1){
   check(prior.rows.length===2,'HISTORY_CHAIN_MISMATCH');
   const before=verifyRow(prior.rows[1]);
   check(previous.sequence===before.sequence+1&&previous.previous_record_sha256===before.record_sha256&&
    Date.parse(previous.observed_at)>=Date.parse(before.observed_at),'HISTORY_CHAIN_MISMATCH');
  }else check(prior.rows.length<=1,'HISTORY_CHAIN_MISMATCH');
  const r=makeRecord(previous,obs,now,id);
  const inserted=await c.query(HISTORY_SQL.insert,[String(r.sequence),JSON.stringify(r)]);
  check(inserted.rowCount===1&&inserted.rows?.[0]?.run_seq===String(r.sequence),'HISTORY_INSERT_MISMATCH');return r;
 });
}
export async function scheduled(c,observe,now=()=>new Date().toISOString(),id=()=>randomUUID()){
 // Session-level lock across both DB connections prevents this runner's concurrent executions.
 await checkHistory(c);
 let locked=false;
 try{
  let l;try{l=await c.query(HISTORY_SQL.lock);}catch{throw new Stop('HISTORY_LOCK_FAILED');}
  check(l.rows?.length===1&&l.rows[0].acquired===true,'MONITOR_ALREADY_RUNNING');locked=true;
  let obs;try{obs=await observe();if(!validObservation(obs))obs=failureObservation(new Stop('INVALID_OPERATIONAL_REPORT'));}catch(e){obs=failureObservation(e);}
  return await append(c,obs,now(),id());
 }finally{
  if(locked){
   try{const r=await c.query(HISTORY_SQL.unlock);check(r.rows?.length===1&&r.rows[0].released===true,'HISTORY_UNLOCK_FAILED');}
   catch{throw new Stop('HISTORY_UNLOCK_FAILED');}
  }
 }
}
export async function recentHistory(c,limit,now=new Date().toISOString()){
 check(isInt(limit)&&limit>=1&&limit<=MAX_HISTORY&&isTime(now),'INVALID_HISTORY_LIMIT');
 return readTransaction(c,async()=>{
  const rows=(await c.query(HISTORY_SQL.recent,[limit])).rows;
  check(Array.isArray(rows)&&rows.length<=limit,'INVALID_HISTORY_ROWS');const records=rows.map(verifyRow);
  for(let i=0;i<records.length-1;i++){
   check(records[i].sequence===records[i+1].sequence+1&&records[i].previous_record_sha256===records[i+1].record_sha256&&
    Date.parse(records[i].observed_at)>=Date.parse(records[i+1].observed_at),'HISTORY_CHAIN_MISMATCH');
  }
  if(records.length&&records.length<limit)check(records.at(-1).sequence===1,'HISTORY_CHAIN_MISMATCH');
  const last=records[0]??null;
  const age=last?(Date.parse(now)-Date.parse(last.observed_at))/3600000:null;
  check(age===null||age>=0,'HISTORY_CLOCK_REGRESSION');
  const stale=age===null||age>STALE_AFTER_HOURS;
  return {status:stale?'history_stale_or_empty':'history_current',stale,age_hours:age===null?null:Number(age.toFixed(3)),stale_after_hours:STALE_AFTER_HOURS,
   latest_sequence:last?.sequence??null,latest_record_sha256:last?.record_sha256??null,latest_effective_severity:last?.effective_severity??null,
   latest_scheduled_exit_code:last?.scheduled_exit_code??null,latest_active_incidents:last?.active_incidents??[],
   checked_adjacent_links:Math.max(0,records.length-1),runs:records.map(r=>({sequence:r.sequence,observed_at:r.observed_at,record_sha256:r.record_sha256,
    operational_health_sha256:r.observation.operational_health_sha256,monitor_status:r.observation.monitor_status,severity:r.effective_severity,
    scheduled_exit_code:r.scheduled_exit_code,summary:r.observation.summary,incident_event_count:r.incident_events.length,active_incident_count:r.active_incidents.length}))};
 });
}
export function historyConnectionString(env){
 const v=env.VENDOR_MONITOR_HISTORY_DATABASE_URL;
 check(typeof v==='string'&&v.length>0&&v.length<=8192&&v!==env.DATABASE_URL,'HISTORY_DATABASE_URL_REQUIRED_OR_NOT_DISTINCT');
 try{const u=new URL(v);check(['postgres:','postgresql:'].includes(u.protocol)&&u.hostname&&u.pathname.length>1,'INVALID_HISTORY_DATABASE_URL');}
 catch{throw new Stop('INVALID_HISTORY_DATABASE_URL');}
 return v;
}
async function withHistory(fn){
 // Load .env for local runs; env values, URLs and SQL errors are never emitted.
 try{const d=await import('dotenv');d.config({quiet:true});}catch{throw new Stop('HISTORY_ENVIRONMENT_UNAVAILABLE');}
 const connectionString=historyConnectionString(process.env);
 const {Pool}=await import('pg');const pool=new Pool({connectionString,max:1,connectionTimeoutMillis:10000,idleTimeoutMillis:10000});
 let client;
 try{client=await pool.connect();return await fn(client);}
 finally{try{client?.release(true);}finally{await pool.end();}}
}
async function observeVendor(b,deps){
 let client,pool;
 try{
  const db=await import('../../db/pool.js');pool=db.pool??db.default?.pool??db.default;client=await pool.connect();
  const r=await healthRun(client,deps,b);
  return observation(r);
 }catch(e){return failureObservation(e);}
 finally{if(pool)try{client?.release(true);}finally{await pool.end();}}
}
const out=(v)=>console.log(JSON.stringify(v,null,2));
async function main(){
 const opts=options(process.argv.slice(2));
 if(opts.mode==='help'){
  console.log('Phase 5D.5: node scripts/contact-enrichment/monitor5d5.mjs [--baseline|--preview|--history-check|--history=N|--init-history --confirm-history-init|--run]');
  console.log('Default --preview reads vendor snapshot only. --init-history explicitly creates isolated history schema. --run reads vendors then appends one aggregate execution record; no vendor writes. Use separate history connection; see README.');return;
 }
 const b=loadBaseline(),deps=repositoryDependencies();check(sha(b)===MONITOR_BASELINE_SHA256,'MONITOR_BASELINE_PIN_MISMATCH');
 if(opts.mode==='baseline'){out(offlineBaseline(b));return;}
 if(opts.mode==='preview'){
  let obs;try{obs=await observeVendor(b,deps);}catch(e){obs=failureObservation(e);}
  out({ok:obs.analysis_complete,phase:'5D.5',mode:'preview; no history write',status:obs.monitor_status,observation:obs,exit_code:obs.scheduled_exit_code,
   history_rows_inserted:0,history_database_connections:0,vendor_scan_attempted:true,...zero()});
  process.exitCode=obs.scheduled_exit_code;return;
 }
 if(opts.mode==='init-history'){
  const r=await withHistory(initHistory);
  out({ok:true,phase:'5D.5',mode:'explicit isolated history schema initialization',status:r.schema_created?'history_schema_created':'history_schema_already_compatible',schema_compatibility_patch:SCHEMA_COMPATIBILITY_PATCH,
   history_schema_created:r.schema_created,history_rows_inserted:0,vendor_database_connections:0,history_database_connections:1,...zero()});return;
 }
 if(opts.mode==='history-check'){
  const r=await withHistory(checkHistory);
  out({ok:true,phase:'5D.5',mode:'read only; history schema check',status:'history_schema_compatible',schema_compatibility_patch:SCHEMA_COMPATIBILITY_PATCH,...r,vendor_database_connections:0,
   history_database_connections:1,history_rows_inserted:0,...zero()});return;
 }
 if(opts.mode==='history'){
  const r=await withHistory(c=>recentHistory(c,opts.limit));
  out({ok:true,phase:'5D.5',mode:'read only; execution history',...r,exit_code:r.stale?2:0,vendor_database_connections:0,history_database_connections:1,history_rows_inserted:0,...zero()});
  process.exitCode=r.stale?2:0;return;
 }
 const record=await withHistory(c=>scheduled(c,()=>observeVendor(b,deps)));
 out({ok:record.observation.analysis_complete,phase:'5D.5',mode:'scheduled monitoring; isolated history append',status:record.observation.monitor_status,
  effective_severity:record.effective_severity,exit_code:record.scheduled_exit_code,history_commit_confirmed:true,history_rows_inserted:1,
  history_database_connections:1,vendor_scan_attempted:true,record,...zero()});
 process.exitCode=record.scheduled_exit_code;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
 main().catch(e=>{
  const code=e instanceof Stop?e.code:'SCHEDULED_MONITOR_EXECUTION_FAILED';
  out({ok:false,phase:'5D.5',schema_compatibility_patch:SCHEMA_COMPATIBILITY_PATCH,mode:'scheduled monitoring; isolated history',status:'monitor_or_history_failed',severity:'critical',exit_code:1,code,
   ...(e instanceof Stop&&e.catalog_diagnostic?{catalog_diagnostic:e.catalog_diagnostic}:{}),
   history_commit_confirmed:null,history_rows_inserted:null,...zero()});process.exitCode=1;
 });
