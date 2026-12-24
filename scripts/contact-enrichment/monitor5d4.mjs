/** Phase 5D.4: consolidated operational reporting, one read-only snapshot. */
import fs from 'node:fs';
import {resolve,dirname,extname,parse,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {repositoryDependencies,SQL} from './coverage5b.mjs';
import {loadBaseline,monitorSnapshot,sha,MONITOR_BASELINE_SHA256} from './monitor5d1.mjs';
import {integritySnapshot,PRIOR_MONITOR_SHA256} from './monitor5d2.mjs';
import {reviewSnapshot,PRIOR_INTEGRITY_SHA256} from './monitor5d3.mjs';

export const PRIOR_WEBSITE_PROVENANCE_SHA256='04e1fbc375d9a73222d9b80188b64f07732a7094d3e3d5163a79eb7b6bfff753';
export const PRIOR_QUEUE_SHA256='f655be8b45855cccbf166cff31d76e05a7b949f4f3d87dc2f12d9f2793d127fc';
export const PRODUCTION_PINS=Object.freeze({monitor:PRIOR_MONITOR_SHA256,integrity:PRIOR_INTEGRITY_SHA256,website_provenance:PRIOR_WEBSITE_PROVENANCE_SHA256,queue:PRIOR_QUEUE_SHA256});
const KNOWN_ALERTS=Object.freeze([
 {origin:'5D.2',severity:'warning',code:'EXCLUDED_ROW_UNMATCHABLE_VALUE_REVIEW_REQUIRED',nonblank_unmatchable_rows_by_signal:{external_id:0,normalized_name:0,website_host:2,phone:0,email:0}},
 {origin:'5D.3',severity:'warning',code:'EXCLUDED_WEBSITE_REVIEW_REQUIRED',rows:2}
]);
const KNOWN_QUEUE=Object.freeze({directory_rows:0,excluded_rows:2,total_rows:2,excluded_nonpublic_hostname_rows:2});
const REQUIRED=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'];
const same=(a,b)=>sha(a)===sha(b);
class Stop extends Error{constructor(code){super(code);this.code=code;}}
const check=(v,code)=>{if(!v)throw new Stop(code);};
const zero=()=>({authorized_to_write:false,fields_written:0,existing_records_changed:0,records_inserted:0,records_deleted:0,records_merged:0,
 opportunities_changed:0,fec_records_changed:0,external_requests:0,contact_delivery_verified:false,evidence_externally_verified:false,
 source_quality_independently_verified:false,outreach_authorized:false,automatic_correction:false,auto_rebaseline:false,
 independent_full_column_prepost_audit:false,independent_fec_or_opportunity_table_audit:false});
const alert=(severity,code,extra={})=>({origin:'5D.4',severity,code,...extra});
const policy=()=>({version:1,aggregate_only:true,private_queue_output:false,one_read_only_snapshot:true,
 all_prior_monitors_replayed:true,coverage_is_contact_presence_not_delivery:true,website_and_provenance_are_syntax_only:true,
 known_warning_tolerance:'explicit --cron only; exact observed baseline, all prior fingerprints, queue fingerprint, classifications and alerts must match',
 report_persistence:'optional exclusive-create local JSON; no database history or automatic scheduler',monitoring_scheduler_configured:false,
 alert_records_can_overlap:true,no_automatic_warning_resolution:true});
export function options(args){
 if(!args.length)return {mode:'live',cron:false,reportOut:null};
 if(args.length===1&&['--baseline','--help'].includes(args[0]))return {mode:args[0].slice(2),cron:false,reportOut:null};
 const o={mode:'live',cron:false,reportOut:null};
 for(const a of args){
  if(a==='--cron'&&!o.cron)o.cron=true;
  else if(a.startsWith('--report-out=')&&o.reportOut===null){
   const p=a.slice(13);check(p.length>0&&p.length<=2048&&!/[\x00-\x1f\x7f]/.test(p)&&extname(p).toLowerCase()==='.json','INVALID_REPORT_PATH');o.reportOut=p;
  }else throw new Stop('UNSUPPORTED_READ_ONLY_OPTION');
 }
 return o;
}
const prefix=(b,pins)=>({phase:'5D.4',mode:'read only; consolidated vendor operational health',
 baseline_sha256:sha(b),baseline_inventory_sha256:b.inventory_sha256,baseline_all_scanned_rows_sha256:b.all_scanned_rows_sha256,
 expected_prior_fingerprints:pins,observed_reference_queue:KNOWN_QUEUE,policy:policy(),...zero()});
export function offlineBaseline(b){
 return {...prefix(b,PRODUCTION_PINS),ok:true,status:'baseline_pin_validated',mode:'offline policy and baseline inspection',
 database_connections:0,live_baseline_verified:false,operational_scan_performed:false,expected_resources:b.coverage.total,
 expected_rows:b.total_vendor_rows_scanned,expected_excluded_rows:b.excluded_rows,baseline_coverage:b.coverage,
 baseline_by_category:b.by_category,baseline_by_cohort:b.by_cohort,report_written:false};
}
function digestMatches(r,key){
 const {[key]:d,checked_at,...body}=r;return typeof d==='string'&&sha(body)===d;
}
export function queueSummary(q,w,p){
 if(!q||!w||!p)return null;
 return {current:{directory_rows:q.directory.rows,excluded_rows:q.excluded.rows,total_rows:q.total_rows,
   excluded_nonpublic_hostname_rows:w.excluded.classification_counts.nonpublic_hostname??0},
  directory_website_review_rows:q.directory.website_review_rows,directory_provenance_review_rows:q.directory.provenance_review_rows,
  excluded_website_review_rows:q.excluded.website_review_rows,excluded_provenance_review_rows:q.excluded.provenance_review_rows,
  reason_counts:{directory:q.directory.reason_counts,excluded:q.excluded.reason_counts},by_category:q.by_category,queue_sha256:q.queue_sha256};
}
const scopeEqual=(a,b,c)=>same(a,b)&&same(b,c);
export function consolidateSnapshot(deps,rows,b,now=new Date().toISOString(),pins=PRODUCTION_PINS){
 let baseline,integrity,review;
 try{
  // No additional database reads: all three engines consume the same in-memory snapshot.
  baseline=monitorSnapshot(deps,rows,b,now);
  integrity=integritySnapshot(deps,rows,b,now,pins.monitor);
  review=reviewSnapshot(deps,rows,b,now,pins.monitor,pins.integrity);
 }catch{throw new Stop('PRIOR_MONITOR_REPLAY_FAILED');}
 check(digestMatches(baseline,'monitor_sha256')&&digestMatches(integrity,'integrity_monitor_sha256')&&digestMatches(review,'website_provenance_monitor_sha256'),'PRIOR_REPORT_DIGEST_INVALID');
 check(integrity.baseline_monitor_sha256===baseline.monitor_sha256&&review.source_monitor_sha256===baseline.monitor_sha256&&
  review.source_integrity_monitor_sha256===integrity.integrity_monitor_sha256,'CROSS_MONITOR_FINGERPRINT_MISMATCH');
 check(scopeEqual(baseline.scope,integrity.scope,review.scope)&&scopeEqual(baseline.coverage,integrity.coverage,review.coverage),'CROSS_MONITOR_RECONCILIATION_FAILED');
 check(!review.private_queue_page,'PRIVATE_QUEUE_NOT_ALLOWED');
 const fingerprints={monitor:baseline.monitor_sha256,integrity:integrity.integrity_monitor_sha256,
  website_provenance:review.website_provenance_monitor_sha256,queue:review.review_queue?.queue_sha256??null};
 const matches=Object.fromEntries(Object.keys(fingerprints).map(k=>[k,fingerprints[k]===pins[k]]));
 const alerts=review.alerts.map(a=>({...a}));
 const q=queueSummary(review.review_queue,review.website_review,review.provenance_review);
 if(review.live_baseline_verified&&!matches.website_provenance)alerts.push(alert('critical','PRIOR_WEBSITE_PROVENANCE_PIN_MISMATCH'));
 if(review.live_baseline_verified&&!matches.queue)alerts.push(alert('critical','PRIOR_REVIEW_QUEUE_PIN_MISMATCH'));
 const delta=q?Object.fromEntries(Object.keys(KNOWN_QUEUE).map(k=>[k,q.current[k]-KNOWN_QUEUE[k]])):null;
 const allPinsMatch=Object.values(matches).every(Boolean);
 // Known exceptions are intentionally narrow. Counts alone cannot authorize tolerance.
 const known=Boolean(review.ok&&review.live_baseline_verified&&allPinsMatch&&q&&same(q.current,KNOWN_QUEUE)&&
  same(alerts,KNOWN_ALERTS)&&review.duplicate_candidate_pairs===0&&review.duplicate_pair_analysis_completed&&review.website_review.directory.review_rows===0&&
  review.website_review.excluded.prior_nonblank_unmatchable_rows===2&&review.website_review.excluded.review_rows===2&&
  same(review.website_review.excluded.classification_counts,{nonpublic_hostname:2})&&review.provenance_review.directory.review_rows===0);
 const counts={critical:alerts.filter(a=>a.severity==='critical').length,warning:alerts.filter(a=>a.severity==='warning').length};
 check(counts.critical+counts.warning===alerts.length,'UNRECOGNIZED_ALERT_SEVERITY');
 const severity=counts.critical?'critical':counts.warning?'warning':'none';
 const valid=baseline.status!=='inventory_scope_invalid';
 const complete=valid&&review.ok===true&&review.duplicate_pair_analysis_completed===true&&review.website_review_performed===true&&review.provenance_review_performed===true;
 const healthy=complete&&severity==='none';
 const status=!valid?'inventory_scope_invalid':severity==='critical'||!complete?'critical_review_required':known?'known_excluded_review_required':healthy?'operational_healthy':'operational_review_required';
 const body={...prefix(b,pins),ok:complete,healthy,status,severity:!complete?'critical':severity,exit_code:healthy?0:2,
  database_connections:1,operational_scan_performed:true,analysis_complete:complete,live_baseline_verified:review.live_baseline_verified,
  inventory_matches_baseline:review.inventory_matches_baseline,scanned_rows_match_baseline:review.scanned_rows_match_baseline,
  all_prior_fingerprints_match:allPinsMatch,prior_fingerprint_matches:matches,fingerprints,
  source_monitor_statuses:{phase5d1:baseline.status,phase5d2:integrity.status,phase5d3:review.status},
  scope:baseline.scope,resources_preserved:baseline.resources_preserved??null,
  coverage:baseline.coverage,by_category:baseline.by_category,by_cohort:baseline.by_cohort,
  remaining_missing_contact_fields:baseline.remaining_missing_contact_fields??null,quality:baseline.quality??null,
  duplicate_monitor:integrity.duplicate_scan??null,duplicate_candidate_pairs:review.duplicate_candidate_pairs,
  duplicate_pair_analysis_completed:review.duplicate_pair_analysis_completed,
  website_review:review.website_review,provenance_review:review.provenance_review,review_queue:q,
  review_queue_delta_from_observed:delta,known_excluded_exception_only:known,warning_tolerance_eligible:known,
  review_required:!healthy,alerts,alert_counts:counts,
  affected_website_provenance_queue_rows:q?.current.total_rows??null,
  operational_checks:{baseline:'replayed',duplicate_integrity:'replayed',website_provenance:'replayed',cross_monitor_reconciliation:'passed'},
  monitoring_scheduler_configured:false};
 return {...body,operational_health_sha256:sha(body),checked_at:now};
}
export function processExit(report,cron=false){
 // Never disguise a failed or incomplete scan. The report's exit_code remains strict.
 return cron&&report.ok&&report.warning_tolerance_eligible===true&&report.known_excluded_exception_only===true&&
  report.severity==='warning'&&report.exit_code===2?0:report.exit_code;
}
export async function run(client,deps,b,now,pins=PRODUCTION_PINS){
 let open=false,report;
 try{
  await client.query(SQL.begin);open=true;
  for(const q of [SQL.statement,SQL.lock,SQL.idle,SQL.timezone])await client.query(q);
  const cols=(await client.query(SQL.schema)).rows.map(c=>c.column_name);
  check(REQUIRED.every(c=>cols.includes(c))&&!cols.some(c=>['firm_id','tenant_id','workspace_id'].includes(c)),'UNEXPECTED_VENDOR_SCHEMA');
  const rows=(await client.query(SQL.inventory)).rows;
  report=consolidateSnapshot(deps,rows,b,now,pins);
 }catch(e){
  if(open)try{await client.query(SQL.rollback);}catch{throw new Stop('READ_ONLY_ROLLBACK_UNCONFIRMED');}
  throw e instanceof Stop?e:new Stop('READ_ONLY_DATABASE_QUERY_FAILED');
 }
 try{await client.query(SQL.rollback);}catch{throw new Stop('READ_ONLY_ROLLBACK_UNCONFIRMED');}
 return report;
}
/** Only explicit local files. Reject links and existing files, never create a directory. */
export function reportPath(value){
 check(typeof value==='string'&&value.length>0&&value.length<=2048&&!/[\x00-\x1f\x7f]/.test(value)&&extname(value).toLowerCase()==='.json','INVALID_REPORT_PATH');
 const p=resolve(value),parent=dirname(p),root=parse(parent).root;
 let current=root;
 try{
  for(const part of parent.slice(root.length).split(sep).filter(Boolean)){
   current=resolve(current,part);const s=fs.lstatSync(current);
   check(s.isDirectory()&&!s.isSymbolicLink(),'UNSAFE_REPORT_DIRECTORY');
  }
  try{fs.lstatSync(p);throw new Stop('REPORT_PATH_EXISTS');}catch(e){if(e.code!=='ENOENT')throw e;}
 }catch(e){throw e instanceof Stop?e:new Stop('REPORT_DIRECTORY_UNAVAILABLE');}
 return p;
}
export function envelope(report,opts){
 return {...report,execution:{cron_mode:opts.cron,strict_exit_code:report.exit_code,process_exit_code:processExit(report,opts.cron),
  known_warning_tolerance_applied:opts.cron&&report.exit_code===2&&processExit(report,true)===0,
  report_written:opts.reportOut!==null}};
}
export function persistReport(destination,record){
 const p=reportPath(destination);let fd;
 try{
  fd=fs.openSync(p,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(record,null,2)+'\n','utf8');fs.fsyncSync(fd);
 }catch(e){throw new Stop(e.code==='EEXIST'?'REPORT_PATH_EXISTS':'REPORT_WRITE_FAILED');}
 finally{if(fd!==undefined)try{fs.closeSync(fd);}catch{throw new Stop('REPORT_WRITE_FAILED');}}
}
async function main(){
 const opts=options(process.argv.slice(2));
 if(opts.mode==='help'){
  console.log('Phase 5D.4: node scripts/contact-enrichment/monitor5d4.mjs [--baseline|--help|[--cron] [--report-out=NEW_JSON]]');
  console.log('Strict exit 0 healthy, 2 review required, 1 failed. --cron only tolerates the exact pinned known excluded-warning snapshot, retaining severity and warning details. Optional report file is aggregate only and never overwritten. No database changes or scheduled jobs.');return;
 }
 const b=loadBaseline(),deps=repositoryDependencies();check(sha(b)===MONITOR_BASELINE_SHA256,'MONITOR_BASELINE_PIN_MISMATCH');
 if(opts.mode==='baseline'){console.log(JSON.stringify(offlineBaseline(b),null,2));return;}
 if(opts.reportOut!==null)reportPath(opts.reportOut);
 const db=await import('../../db/pool.js'),pool=db.pool??db.default?.pool??db.default;
 let client,report;
 try{client=await pool.connect();report=await run(client,deps,b);}
 finally{try{client?.release(true);}finally{await pool.end();}}
 // A successful report is emitted only after database rollback and release.
 const final=envelope(report,opts);
 if(opts.reportOut!==null)persistReport(opts.reportOut,final);
 console.log(JSON.stringify(final,null,2));process.exitCode=final.execution.process_exit_code;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
 main().catch(e=>{
  const code=e instanceof Stop?e.code:'MONITOR_EXECUTION_FAILED';
  console.log(JSON.stringify({ok:false,phase:'5D.4',mode:'read only; consolidated vendor operational health',healthy:false,status:'monitor_failed',
   severity:'critical',exit_code:1,code,report_written:false,...zero()},null,2));process.exitCode=1;
 });
