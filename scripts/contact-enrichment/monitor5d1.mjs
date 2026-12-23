/** Phase 5D.1: immutable, aggregate-only vendor baseline monitor. */
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {BASELINE_SHA256,CATEGORIES,repositoryDependencies,buildAudit,options as auditOptions,SQL} from './coverage5b.mjs';

export const MONITOR_BASELINE_SHA256='32fb13feed4cb537607af110460a7332a536a8994e9b5863daa08fc0714873df';
const FIELDS=['total','phone','email','both','neither','phone_only','email_only','missing_phone','missing_email','incomplete','at_least_one'];
const COVERED=['phone','email','both','at_least_one'];
const COHORTS=['batch67','batches68_80','batches81_93','batch94'];
const QUALITY=['research_holds','shared_phone_records','shared_email_records','shared_phone_groups','shared_email_groups','website_needs_review','phone_format_review','email_format_review','phone_blank','email_blank'];
const REQUIRED=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'];
const SOURCE='sourced_company_directory',MAX_ROWS=10000;
const canonical=v=>Array.isArray(v)?v.map(canonical):v!==null&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
export const sha=v=>createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
const cmp=(a,b)=>a<b?-1:a>b?1:0;
export const rowsHash=rows=>sha([...rows].sort((a,b)=>cmp(String(a.id),String(b.id))));
const same=(a,b)=>sha(a)===sha(b);
const pct=(n,d)=>d?Number((100*n/d).toFixed(2)):null;
class Stop extends Error{constructor(code){super(code);this.code=code;}}
const check=(v,code)=>{if(!v)throw new Stop(code);};
const integer=n=>Number.isSafeInteger(n)&&n>=0;
const zero=()=>({authorized_to_write:false,fields_written:0,existing_records_changed:0,records_inserted:0,external_requests:0,contact_delivery_verified:false,source_quality_independently_verified:false,outreach_authorized:false});
function freeze(o){if(o&&typeof o==='object'){Object.values(o).forEach(freeze);Object.freeze(o);}return o;}
export function loadBaseline(){
 const b=JSON.parse(readFileSync(new URL('./monitor5d1-baseline.json',import.meta.url),'utf8').replace(/^\uFEFF/,''));
 check(sha(b)===MONITOR_BASELINE_SHA256,'MONITOR_BASELINE_PIN_MISMATCH');
 check(b.manifest_config_sha256===BASELINE_SHA256&&b.manifest_count===28,'MANIFEST_BASELINE_PIN_MISMATCH');
 validateBaseline(b);
 return freeze(b);
}
function validCoverage(c){
 return c&&FIELDS.every(k=>integer(c[k]))&&
 c.total===c.both+c.neither+c.phone_only+c.email_only&&c.phone===c.both+c.phone_only&&
 c.email===c.both+c.email_only&&c.missing_phone===c.total-c.phone&&
 c.missing_email===c.total-c.email&&c.incomplete===c.total-c.both&&c.at_least_one===c.total-c.neither;
}
function validateBaseline(b){
 check(b&&b.version===1&&b.phase==='5D.1'&&b.source_phase==='5C.6'&&b.coverage.total===1000&&
 integer(b.total_vendor_rows_scanned)&&integer(b.excluded_rows)&&b.total_vendor_rows_scanned===b.coverage.total+b.excluded_rows&&
 ['source_audit_sha256','inventory_sha256','all_scanned_rows_sha256','history_sha256','approval_manifest_sha256','manifest_config_sha256'].every(k=>/^[a-f0-9]{64}$/.test(b[k]??'')),
 'INVALID_MONITOR_BASELINE');
 check(validCoverage(b.coverage)&&QUALITY.every(k=>integer(b.quality[k])),'INVALID_BASELINE_METRICS');
 for(const [set,keys] of [[b.by_category,CATEGORIES],[b.by_cohort,COHORTS]]){
  check(set&&Object.keys(set).length===keys.length&&keys.every(k=>validCoverage(set[k])),'INVALID_BASELINE_BREAKDOWN');
  check(FIELDS.every(k=>keys.reduce((sum,key)=>sum+set[key][k],0)===b.coverage[k]),'BASELINE_BREAKDOWN_MISMATCH');
 }
}
export function options(args){
 if(args.length===0)return 'live';
 if(args.length===1&&args[0]==='--baseline')return 'baseline';
 if(args.length===1&&args[0]==='--help')return 'help';
 throw new Stop('UNSUPPORTED_READ_ONLY_OPTION');
}
const coverage=c=>Object.fromEntries(FIELDS.map(k=>[k,k==='at_least_one'?c.total-c.neither:c[k]]));
const percentages=c=>Object.fromEntries([...COVERED,'neither'].map(k=>[k,pct(c[k],c.total)]));
const delta=(c,b)=>Object.fromEntries(FIELDS.map(k=>[k,c[k]-b[k]]));
const pctDelta=(c,b)=>Object.fromEntries([...COVERED,'neither'].map(k=>[k,Number((pct(c[k],c.total)-pct(b[k],b.total)).toFixed(2))]));
function comparison(c,b){
 check(validCoverage(c),'INVALID_LIVE_COVERAGE');
 return {baseline:b,current:c,delta:delta(c,b),baseline_pct:percentages(b),current_pct:percentages(c),delta_percentage_points:pctDelta(c,b)};
}
function quality(a){
 return Object.fromEntries(QUALITY.map(k=>[k,k==='shared_phone_groups'?a.shared_contact_groups.phone:k==='shared_email_groups'?a.shared_contact_groups.email:a.coverage[k]]));
}
function scopeOf(deps,rows){
 const expected=new Set(deps.items.map(x=>x.profile.external_id));
 check(deps.items.length===1000&&expected.size===1000,'INVALID_MONITOR_DIRECTORY');
 const observed=new Map(),ids=new Set();
 let unexpected=0,wrongSource=0,duplicateRowIds=0,duplicateIdentities=0,invalidRows=0,excluded=0;
 for(const r of rows){
  if(!r||typeof r!=='object'||Array.isArray(r)){invalidRows++;continue;}
  if(r.id==null||ids.has(String(r.id)))duplicateRowIds++;
  else ids.add(String(r.id));
  if(expected.has(r.external_id)){
   if(observed.has(r.external_id))duplicateIdentities++;
   observed.set(r.external_id,true);
   if(r.source!==SOURCE)wrongSource++;
   if(![r.website,r.phone,r.email].every(v=>v===null||typeof v==='string'))invalidRows++;
  }else if(r.source===SOURCE)unexpected++;
  else excluded++;
 }
 return {expected_directory_resources:expected.size,observed_directory_identities:observed.size,
  missing_directory_identities:expected.size-observed.size,unexpected_sourced_rows:unexpected,
  duplicate_directory_identities:duplicateIdentities,wrong_source_rows:wrongSource,
  duplicate_or_missing_row_ids:duplicateRowIds,invalid_rows:invalidRows,total_vendor_rows_scanned:rows.length,
  excluded_rows:excluded};
}
const scopeKeys=['missing_directory_identities','unexpected_sourced_rows','duplicate_directory_identities','wrong_source_rows','duplicate_or_missing_row_ids','invalid_rows'];
const baseRef=b=>({baseline_sha256:sha(b),baseline_source_phase:b.source_phase,baseline_source_date:b.source_date,source_audit_sha256:b.source_audit_sha256,
 baseline_inventory_sha256:b.inventory_sha256,baseline_all_scanned_rows_sha256:b.all_scanned_rows_sha256,manifest_config_sha256:b.manifest_config_sha256});
const reportDigest=r=>sha(r);
function finish(r,now){
 return {...r,monitor_sha256:reportDigest(r),checked_at:now};
}
const alert=(severity,code,extra={})=>({severity,code,...extra});
const scopePrefix=(b)=>({phase:'5D.1',mode:'read only; vendor baseline monitoring',...baseRef(b),...zero(),database_connections:1,
 coverage_is_contact_presence_not_delivery:true,independent_full_column_prepost_audit:false,independent_fec_or_opportunity_table_audit:false,auto_rebaseline:false,monitoring_scheduler_configured:false});
/**
 * Pure comparison of a single transaction snapshot. Tests may pass an in-memory
 * synthetic baseline; the CLI loads only the immutable production baseline.
 */
export function monitorSnapshot(deps,rows,b,now=new Date().toISOString()){
 validateBaseline(b);
 const common=scopePrefix(b);
 if(!Array.isArray(rows)||rows.length>MAX_ROWS){
  const body={...common,ok:false,healthy:false,status:'inventory_scope_invalid',severity:'critical',exit_code:2,
   snapshot_unchanged:false,coverage_unchanged:null,coverage:null,by_category:null,by_cohort:null,
   alerts:[alert('critical','SCAN_LIMIT_OR_INVALID_RESULT')],scope:null};
  return finish(body,now);
 }
 const scope=scopeOf(deps,rows);
 if(scopeKeys.some(k=>scope[k]!==0)){
  // Never print guessed coverage or hashes of ambiguous inventory.
  const alerts=scopeKeys.filter(k=>scope[k]>0).map(k=>alert('critical','DIRECTORY_SCOPE_INTEGRITY_FAILURE',{metric:k,count:scope[k]}));
  const body={...common,ok:false,healthy:false,status:'inventory_scope_invalid',severity:'critical',exit_code:2,
   snapshot_unchanged:false,coverage_unchanged:null,coverage:null,by_category:null,by_cohort:null,scope,alerts};
  return finish(body,now);
 }
 let a;
 try{a=buildAudit(deps,rows,auditOptions(['--summary']));}
 catch{throw new Stop('DIRECTORY_AUDIT_VALIDATION_FAILED');}
 const current=coverage(a.coverage),q=quality(a),full=rowsHash(rows),inventory=a.inventory_sha256;
 const inventoryMatches=inventory===b.inventory_sha256,scannedMatches=full===b.all_scanned_rows_sha256;
 const snapshotUnchanged=inventoryMatches&&scannedMatches;
 const overall=comparison(current,b.coverage);
 const cats=Object.fromEntries(CATEGORIES.map(k=>[k,comparison(coverage(a.by_category[k]),b.by_category[k])]));
 const cohorts=Object.fromEntries(COHORTS.map(k=>[k,comparison(coverage(a.by_cohort[k]),b.by_cohort[k])]));
 const coverageUnchanged=same(current,b.coverage)&&Object.values(cats).every(x=>same(x.current,x.baseline))&&Object.values(cohorts).every(x=>same(x.current,x.baseline));
 const qualityUnchanged=same(q,b.quality);
 const alerts=[];
 if(!inventoryMatches)alerts.push(alert('warning','DIRECTORY_INVENTORY_FINGERPRINT_DRIFT'));
 if(!scannedMatches)alerts.push(alert('warning','SCANNED_ROWS_FINGERPRINT_DRIFT'));
 if(rows.length!==b.total_vendor_rows_scanned||scope.excluded_rows!==b.excluded_rows)
  alerts.push(alert('warning','SCANNED_SCOPE_COUNT_DRIFT',{baseline_rows:b.total_vendor_rows_scanned,current_rows:rows.length,baseline_excluded:b.excluded_rows,current_excluded:scope.excluded_rows}));
 for(const [kind,groups] of [['overall',{all:overall}],['category',cats],['cohort',cohorts]]){
  for(const [name,c] of Object.entries(groups)){
   const reduced=COVERED.filter(k=>c.delta[k]<0);
   if(reduced.length)alerts.push(alert('critical','CONTACT_COVERAGE_REGRESSION',{scope:kind,group:name,metrics:reduced.map(k=>({metric:k,baseline:c.baseline[k],current:c.current[k],delta:c.delta[k]}))}));
  }
 }
 for(const k of QUALITY)if(q[k]>b.quality[k])alerts.push(alert('critical','DATA_QUALITY_REGRESSION',{metric:k,baseline:b.quality[k],current:q[k]}));
 if(!coverageUnchanged&&!alerts.some(x=>x.code==='CONTACT_COVERAGE_REGRESSION'))alerts.push(alert('warning','COVERAGE_CHANGED_REVIEW_REQUIRED'));
 if(!qualityUnchanged&&!QUALITY.some(k=>q[k]>b.quality[k]))alerts.push(alert('warning','QUALITY_CHANGED_REVIEW_REQUIRED'));
 if(snapshotUnchanged&&(!coverageUnchanged||!qualityUnchanged||scope.excluded_rows!==b.excluded_rows||rows.length!==b.total_vendor_rows_scanned))
  alerts.push(alert('critical','PINNED_SNAPSHOT_METRICS_MISMATCH'));
 const severity=alerts.some(x=>x.severity==='critical')?'critical':alerts.length?'warning':'none';
 const healthy=severity==='none';
 const body={...common,ok:true,healthy,status:healthy?'baseline_healthy':severity==='critical'?'critical_review_required':'drift_review_required',severity,exit_code:healthy?0:2,
  scope,resources_preserved:current.total,total_vendor_rows_scanned:rows.length,excluded_rows:scope.excluded_rows,
  inventory_sha256:inventory,all_scanned_rows_sha256:full,inventory_matches_baseline:inventoryMatches,scanned_rows_match_baseline:scannedMatches,
  snapshot_unchanged:snapshotUnchanged,coverage_unchanged:coverageUnchanged,quality_unchanged:qualityUnchanged,
  coverage:overall,by_category:cats,by_cohort:cohorts,
  remaining_missing_contact_fields:current.missing_phone+current.missing_email,
  quality:{baseline:b.quality,current:q,delta:Object.fromEntries(QUALITY.map(k=>[k,q[k]-b.quality[k]])),review_reason_counts:a.review_reasons},
  alerts,alert_counts:{critical:alerts.filter(x=>x.severity==='critical').length,warning:alerts.filter(x=>x.severity==='warning').length}};
 return finish(body,now);
}
export async function run(client,deps,b,now){
 let open=false,report;
 try{
  await client.query(SQL.begin);open=true;
  for(const q of [SQL.statement,SQL.lock,SQL.idle,SQL.timezone])await client.query(q);
  const cols=(await client.query(SQL.schema)).rows.map(c=>c.column_name);
  check(REQUIRED.every(c=>cols.includes(c))&&!cols.some(c=>['firm_id','tenant_id','workspace_id'].includes(c)),'UNEXPECTED_VENDOR_SCHEMA');
  const rows=(await client.query(SQL.inventory)).rows;
  report=monitorSnapshot(deps,rows,b,now);
 }catch(e){
  if(open)try{await client.query(SQL.rollback);}catch{throw new Stop('READ_ONLY_ROLLBACK_UNCONFIRMED');}
  throw e instanceof Stop?e:new Stop('READ_ONLY_DATABASE_QUERY_FAILED');
 }
 try{await client.query(SQL.rollback);}catch{throw new Stop('READ_ONLY_ROLLBACK_UNCONFIRMED');}
 return report;
}
export function offlineBaseline(b){
 return {ok:true,phase:'5D.1',mode:'offline baseline inspection',status:'baseline_pin_validated',...baseRef(b),
  baseline:b,baseline_verified_against_live_database:false,database_connections:0,...zero()};
}
async function main(){
 const mode=options(process.argv.slice(2));
 if(mode==='help'){
  console.log('Phase 5D.1: node scripts/contact-enrichment/monitor5d1.mjs [--baseline|--help]');
  console.log('Default: live aggregate-only read-only monitor. Exit 0 healthy, 2 review required, 1 execution failure. --baseline: offline pin inspection. No mutation or rebaseline options.');return;
 }
 const b=loadBaseline(),deps=repositoryDependencies();
 if(mode==='baseline'){console.log(JSON.stringify(offlineBaseline(b),null,2));return;}
 const db=await import('../../db/pool.js'),pool=db.pool??db.default?.pool??db.default;
 let client,report;
 try{client=await pool.connect();report=await run(client,deps,b);}
 finally{try{client?.release(true);}finally{await pool.end();}}
 console.log(JSON.stringify(report,null,2));process.exitCode=report.exit_code;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
 main().catch(e=>{
  const code=e instanceof Stop?e.code:'MONITOR_EXECUTION_FAILED';
  // No raw database errors, contacts, paths, credentials or identity details.
  console.log(JSON.stringify({ok:false,phase:'5D.1',mode:'read only; vendor baseline monitoring',status:'monitor_failed',severity:'critical',healthy:false,exit_code:1,code,...zero()},null,2));
  process.exitCode=1;
 });
