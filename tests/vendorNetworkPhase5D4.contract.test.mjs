import {test} from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {repositoryDependencies,buildAudit,options as auditOptions,SQL} from '../scripts/contact-enrichment/coverage5b.mjs';
import {loadBaseline,monitorSnapshot,rowsHash,sha} from '../scripts/contact-enrichment/monitor5d1.mjs';
import {options,offlineBaseline,nameKey,hostKey,phoneKey,emailKey,scanSignals,integritySnapshot,run,PRIOR_MONITOR_SHA256,MAX_PAIR_INCIDENCES} from '../scripts/contact-enrichment/monitor5d2.mjs';

import {options as reviewOptions,offlineBaseline as reviewBaseline,classifyUrl,contextCues,reviewSnapshot,run as reviewRun,PRIOR_INTEGRITY_SHA256,PAGE_SIZE,scanReview} from '../scripts/contact-enrichment/monitor5d3.mjs';

import {options as healthOptions,offlineBaseline as healthBaseline,consolidateSnapshot,processExit,envelope,persistReport,reportPath,run as healthRun,PRODUCTION_PINS,PRIOR_WEBSITE_PROVENANCE_SHA256,PRIOR_QUEUE_SHA256} from '../scripts/contact-enrichment/monitor5d4.mjs';

const deps=repositoryDependencies(),production=loadBaseline(),day='2026-12-23T12:00:00.000Z',SOURCE='sourced_company_directory';
const C=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'];
const mk=(id,props={})=>({id,external_id:'manual:'+id,source:'manual',name:null,vendor_name:null,website:null,email:null,phone:null,...props});
const rows=[
 ...deps.items.map(({profile:p},i)=>({id:i+3,external_id:p.external_id,source:deps.config.source,
  name:p.name,vendor_name:p.name,website:p.website,phone:p.phone,email:p.email,category:p.category??'Political services',
  notes_text:JSON.stringify({directory_profile:p.external_id,source_url:p.source_url,field_sources:p.field_sources,
   contact_delivery_verified:false,fec_identity_status:'not_linked',entity_type:p.entity_type,committee_id:p.committee_id,identity_basis:p.identity_basis,
   identity_source_url:p.identity_source_url,contact_purpose:p.contact_purpose}),updated:'fixture',version:'1'})),
 mk(1,{name:'Excluded private record',website:'https://fixture.internal/private-secret',phone:'212-555-9999',email:'excluded-private@example.com'}),
 mk(2,{name:'Different excluded private record',website:'https://fixture.local/private-secret',phone:'212-555-9998',email:'excluded-private2@example.com'})
];
const a=buildAudit(deps,rows,auditOptions(['--summary']));
const coverage=c=>Object.fromEntries(Object.keys(production.coverage).map(k=>[k,k==='at_least_one'?c.total-c.neither:c[k]]));
const b={...structuredClone(production),inventory_sha256:a.inventory_sha256,all_scanned_rows_sha256:rowsHash(rows),coverage:coverage(a.coverage),
 by_category:Object.fromEntries(Object.entries(a.by_category).map(([k,v])=>[k,coverage(v)])),
 by_cohort:Object.fromEntries(Object.entries(a.by_cohort).map(([k,v])=>[k,coverage(v)])),
 quality:Object.fromEntries(Object.keys(production.quality).map(k=>[k,k==='shared_phone_groups'?a.shared_contact_groups.phone:k==='shared_email_groups'?a.shared_contact_groups.email:a.coverage[k]]))};
const fixtureMonitor=monitorSnapshot(deps,rows,b,day);
assert.equal(fixtureMonitor.status,'baseline_healthy');
const expected=fixtureMonitor.monitor_sha256;
const inspect=(r=rows,now=day,prior=expected)=>integritySnapshot(deps,r,b,now,prior);
const has=(r,code)=>r.alerts.some(x=>x.code===code);
function client({initial=rows,columns=C,failAt=null,rollbackFailure=false}={}){
 return {calls:[],async query(sql){
  this.calls.push(sql);assert.ok(Object.values(SQL).includes(sql),'Unexpected SQL');
  if(sql===SQL.rollback&&rollbackFailure)throw Error('private rollback failure');
  if(sql===failAt)throw Error('private query failure');
  if(sql===SQL.schema)return {rows:columns.map(column_name=>({column_name}))};
  if(sql===SQL.inventory)return {rows:structuredClone(initial)};
  return {};
 }};
}


const prior=inspect(),expectedIntegrity=prior.integrity_monitor_sha256;
const review=(r=rows,opts=reviewOptions([]),time=day,pin=expectedIntegrity)=>reviewSnapshot(deps,r,b,time,expected,pin,opts);
const changed=(id,fn)=>rows.map(r=>String(r.id)===String(id)?fn(structuredClone(r)):r);
const updateNotes=(r,fn)=>{const n=JSON.parse(r.notes_text);fn(n);return {...r,notes_text:JSON.stringify(n)};};

const fixtureReview=review();
const pins={monitor:expected,integrity:expectedIntegrity,website_provenance:fixtureReview.website_provenance_monitor_sha256,queue:fixtureReview.review_queue.queue_sha256};
const health=(r=rows,p=pins,now=day)=>consolidateSnapshot(deps,r,b,now,p);
const safeTemp=()=>fs.mkdtempSync(path.join(fs.realpathSync(tmpdir()),'vs-d4-test-'));
test('production reference pins and offline baseline agree with observed production',()=>{
 const r=healthBaseline(production);
 assert.equal(PRIOR_WEBSITE_PROVENANCE_SHA256,'04e1fbc375d9a73222d9b80188b64f07732a7094d3e3d5163a79eb7b6bfff753');
 assert.equal(PRIOR_QUEUE_SHA256,'f655be8b45855cccbf166cff31d76e05a7b949f4f3d87dc2f12d9f2793d127fc');
 assert.equal(r.expected_prior_fingerprints.monitor,PRIOR_MONITOR_SHA256);
 assert.equal(r.expected_prior_fingerprints.integrity,PRIOR_INTEGRITY_SHA256);
 assert.equal(r.expected_resources,1000);assert.equal(r.expected_rows,1002);assert.equal(r.expected_excluded_rows,2);
 assert.equal(r.baseline_coverage.phone,820);assert.equal(r.baseline_coverage.email,622);
 assert.equal(r.database_connections,0);assert.equal(r.operational_scan_performed,false);
});
test('only documented options accepted; report output is explicit and JSON only',()=>{
 assert.deepEqual(healthOptions([]),{mode:'live',cron:false,reportOut:null});
 assert.deepEqual(healthOptions(['--cron','--report-out=abc.json']),{mode:'live',cron:true,reportOut:'abc.json'});
 assert.equal(healthOptions(['--baseline']).mode,'baseline');assert.equal(healthOptions(['--help']).mode,'help');
 for(const a of [['--apply'],['--queue=all'],['--rebaseline'],['--ignore-warnings'],['--cron','--cron'],['--baseline','--cron'],['--report-out='],['--report-out=x.txt'],['--report-out=x.json','--report-out=y.json'],['--report-out=x\x00.json'],['--expected-plan=foo']]) assert.throws(()=>healthOptions(a));
});
test('all prior reports are replayed and every fingerprint reconciles for unchanged fixture',()=>{
 const r=health();assert.equal(r.live_baseline_verified,true);assert.equal(r.all_prior_fingerprints_match,true);
 assert.equal(r.analysis_complete,true);assert.equal(r.database_connections,1);assert.equal(r.ok,true);
 assert.equal(r.scope.total_vendor_rows_scanned,1002);assert.equal(r.resources_preserved,1000);
 assert.equal(r.operational_checks.cross_monitor_reconciliation,'passed');
 assert.deepEqual(r.fingerprints,pins);
 assert.deepEqual(r.source_monitor_statuses,{phase5d1:'baseline_healthy',phase5d2:'integrity_review_required',phase5d3:'website_provenance_review_required'});
});
test('exact known exception snapshot remains warning, unhealthy and review-required',()=>{
 const r=health();
 assert.equal(r.known_excluded_exception_only,true);
 assert.equal(r.status,'known_excluded_review_required');assert.equal(r.healthy,false);assert.equal(r.review_required,true);
 assert.equal(r.severity,'warning');assert.equal(r.exit_code,2);assert.deepEqual(r.alert_counts,{critical:0,warning:2});
 assert.equal(r.affected_website_provenance_queue_rows,2);
 assert.equal(r.review_queue.current.directory_rows,0);assert.equal(r.review_queue.current.excluded_rows,2);
 assert.deepEqual(r.review_queue_delta_from_observed,{directory_rows:0,excluded_rows:0,total_rows:0,excluded_nonpublic_hostname_rows:0});
});
test('CRON mode changes process exit only for exact known warnings; status still warning',()=>{
 const r=health(),strict=envelope(r,healthOptions([])),cron=envelope(r,healthOptions(['--cron']));
 assert.equal(strict.execution.process_exit_code,2);assert.equal(cron.execution.process_exit_code,0);
 assert.equal(cron.execution.strict_exit_code,2);assert.equal(cron.execution.known_warning_tolerance_applied,true);
 assert.equal(cron.healthy,false);assert.equal(cron.review_required,true);assert.equal(cron.alert_counts.warning,2);
 assert.equal(cron.operational_health_sha256,strict.operational_health_sha256);
});
test('all coverage groups, rates, gap counts and deltas retained',()=>{
 const r=health();assert.deepEqual(r.coverage.current,b.coverage);
 assert.equal(r.remaining_missing_contact_fields,b.coverage.missing_email+b.coverage.missing_phone);
 assert.deepEqual(r.by_category.mail.current,b.by_category.mail);assert.deepEqual(r.by_cohort.batch67.current,b.by_cohort.batch67);
 assert.equal(r.coverage.current_pct.at_least_one,Number((100*b.coverage.at_least_one/1000).toFixed(2)));
 assert.equal(r.coverage.delta.phone,0);assert.equal(r.coverage.delta_percentage_points.email,0);
});
test('duplicate signal, website and provenance summary includes exact counts without private values',()=>{
 const r=health(),str=JSON.stringify(r);
 assert.equal(r.duplicate_candidate_pairs,fixtureReview.duplicate_candidate_pairs);
 assert.equal(r.duplicate_monitor.signal_groups.website_host.nonblank_unmatchable_rows.excluded,2);
 assert.equal(r.website_review.directory.rows,1000);assert.equal(r.provenance_review.directory.rows,1000);
 for(const raw of ['private-secret','Excluded private record','excluded-private@example.com','fixture.internal','"row_id"','"review_ref"','"private_queue_page"','"notes_text"'])assert.ok(!str.includes(raw),raw);
});
test('all report modes and timestamps yield same operational fingerprint for same snapshot',()=>{
 const r=health(),later=health([...rows].reverse(),pins,'2026-12-24T01:00:00Z');
 assert.equal(r.operational_health_sha256,later.operational_health_sha256);
 const {operational_health_sha256,checked_at,...body}=r;assert.equal(sha(body),operational_health_sha256);
});
test('unchanged excluded warning counts are not enough when scanned snapshot changes',()=>{
 const r=health(changed(1,x=>({...x,website:'https://different.internal/'})));
 assert.equal(r.live_baseline_verified,false);assert.equal(r.known_excluded_exception_only,false);
 assert.equal(r.review_queue.current.excluded_rows,2);assert.equal(r.review_queue_delta_from_observed.excluded_rows,0);
 assert.equal(r.status,'operational_review_required');assert.equal(processExit(r,true),2);
 assert.ok(has(r,'SCANNED_ROWS_FINGERPRINT_DRIFT'));
});
test('resolved excluded warning is drift, not automatic rebaseline',()=>{
 const r=health(changed(1,x=>({...x,website:'https://new-excluded-firm.com/'})));
 assert.equal(r.review_queue.current.excluded_rows,1);
 assert.equal(r.review_queue_delta_from_observed.excluded_rows,-1);
 assert.equal(r.known_excluded_exception_only,false);
 assert.equal(r.auto_rebaseline,false);assert.equal(processExit(r,true),2);
});
test('new excluded review classification is not tolerated',()=>{
 const r=health(changed(1,x=>({...x,website:'unknown'})));
 assert.equal(r.review_queue.current.excluded_rows,2);assert.equal(r.review_queue_delta_from_observed.excluded_nonpublic_hostname_rows,-1);
 assert.equal(r.warning_tolerance_eligible,false);assert.equal(processExit(r,true),2);
});
test('wrong observed 5D.3 pin is critical for unchanged snapshot',()=>{
 const r=health(rows,{...pins,website_provenance:'0'.repeat(64)});
 assert.equal(r.live_baseline_verified,true);assert.equal(r.status,'critical_review_required');assert.ok(has(r,'PRIOR_WEBSITE_PROVENANCE_PIN_MISMATCH'));
 assert.equal(processExit(r,true),2);
});
test('wrong queue fingerprint alone is critical and cannot be tolerated',()=>{
 const r=health(rows,{...pins,queue:'0'.repeat(64)});
 assert.equal(r.prior_fingerprint_matches.queue,false);assert.ok(has(r,'PRIOR_REVIEW_QUEUE_PIN_MISMATCH'));assert.equal(processExit(r,true),2);
});
test('wrong prior 5D.2 pin raises inherited critical alert',()=>{
 const r=health(rows,{...pins,integrity:'0'.repeat(64)});
 assert.ok(has(r,'PRIOR_INTEGRITY_PIN_MISMATCH'));assert.equal(r.known_excluded_exception_only,false);
 assert.equal(r.severity,'critical');assert.equal(processExit(r,true),2);
});
test('changed directory contact coverage is critical and counted by category',()=>{
 const row=rows.find(x=>x.source===SOURCE&&x.phone),r=health(changed(row.id,x=>({...x,phone:null})));
 assert.ok(has(r,'CONTACT_COVERAGE_REGRESSION'));assert.equal(r.coverage.delta.phone,-1);assert.equal(r.status,'critical_review_required');
 assert.equal(r.warning_tolerance_eligible,false);assert.equal(processExit(r,true),2);
});
test('new duplicate candidate cannot be treated as known exception',()=>{
 const r=health(changed(1,x=>({...x,phone:rows[0].phone,name:rows[0].name})));
 assert.ok(r.duplicate_candidate_pairs>0);assert.equal(r.warning_tolerance_eligible,false);assert.equal(processExit(r,true),2);
});
test('ambiguous inventory withholds all derived coverage, queues and duplicate results',()=>{
 const r=health(rows.slice(1));
 assert.equal(r.status,'inventory_scope_invalid');assert.equal(r.analysis_complete,false);assert.equal(r.coverage,null);
 assert.equal(r.by_category,null);assert.equal(r.duplicate_monitor,null);assert.equal(r.review_queue,null);
 assert.equal(r.warning_tolerance_eligible,false);assert.equal(processExit(r,true),2);
});
test('pair incidence cap does not masquerade as complete or healthy',()=>{
 const many=Array.from({length:500},(_,i)=>mk(i+2000,{name:'Identical synthetic vendor'}));
 const r=health([...rows,...many]);assert.equal(r.duplicate_pair_analysis_completed,false);assert.equal(r.analysis_complete,false);
 assert.equal(r.ok,false);assert.equal(r.status,'critical_review_required');assert.equal(r.duplicate_candidate_pairs,null);assert.ok(has(r,'PAIR_ANALYSIS_LIMIT_EXCEEDED'));
 assert.equal(processExit(r,true),2);
});
test('a separately pinned healthy synthetic snapshot yields exit zero in both modes; failure never tolerated',()=>{
 const cleanRows=rows.map(x=>x.id===1||x.id===2?{...x,website:null}:x);
 const cleanBaseline={...b,all_scanned_rows_sha256:rowsHash(cleanRows)};
 const m=monitorSnapshot(deps,cleanRows,cleanBaseline,day);
 const i=integritySnapshot(deps,cleanRows,cleanBaseline,day,m.monitor_sha256);
 const rev=reviewSnapshot(deps,cleanRows,cleanBaseline,day,m.monitor_sha256,i.integrity_monitor_sha256);
 const r=consolidateSnapshot(deps,cleanRows,cleanBaseline,day,{monitor:m.monitor_sha256,integrity:i.integrity_monitor_sha256,website_provenance:rev.website_provenance_monitor_sha256,queue:rev.review_queue.queue_sha256});
 assert.equal(r.healthy,true);assert.equal(r.status,'operational_healthy');assert.equal(r.review_required,false);
 assert.equal(r.known_excluded_exception_only,false);assert.equal(processExit(r,false),0);assert.equal(processExit(r,true),0);
 assert.equal(processExit({ok:false,severity:'critical',exit_code:1,warning_tolerance_eligible:true,known_excluded_exception_only:true},true),1);
});
test('transaction performs exactly one inventory SELECT and rolls back before return',async()=>{
 const c=client(),r=await healthRun(c,deps,b,day,pins);assert.equal(r.ok,true);
 assert.deepEqual(c.calls,[SQL.begin,SQL.statement,SQL.lock,SQL.idle,SQL.timezone,SQL.schema,SQL.inventory,SQL.rollback]);
});
test('schema and query failure sanitized with rollback; rollback failure fails closed',async()=>{
 const c=client({failAt:SQL.inventory});await assert.rejects(healthRun(c,deps,b,day,pins),/READ_ONLY_DATABASE_QUERY_FAILED/);assert.equal(c.calls.at(-1),SQL.rollback);
 const d=client({columns:[...C,'tenant_id']});await assert.rejects(healthRun(d,deps,b,day,pins),/UNEXPECTED_VENDOR_SCHEMA/);assert.equal(d.calls.at(-1),SQL.rollback);
 await assert.rejects(healthRun(client({rollbackFailure:true}),deps,b,day,pins),/READ_ONLY_ROLLBACK_UNCONFIRMED/);
});
test('optional aggregate report file round trips; existing report is never overwritten',()=>{
 const dir=safeTemp();
 try{
  const p=path.join(dir,'report.json'),opts=healthOptions(['--cron','--report-out='+p]),record=envelope(health(),opts);
  assert.equal(reportPath(p),p);persistReport(p,record);
  assert.deepEqual(JSON.parse(fs.readFileSync(p,'utf8')),record);
  if(process.platform!=='win32')assert.equal(fs.statSync(p).mode&0o777,0o600);
  const before=fs.readFileSync(p,'utf8');assert.throws(()=>persistReport(p,record),/REPORT_PATH_EXISTS/);assert.equal(fs.readFileSync(p,'utf8'),before);
  assert.equal(record.execution.report_written,true);
  assert.ok(!before.includes('private-secret'));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('report path rejects missing directory, invalid extension, directory and existing symlink',()=>{
 const dir=safeTemp();
 try{
  assert.throws(()=>reportPath(path.join(dir,'missing','report.json')),/REPORT_DIRECTORY_UNAVAILABLE/);
  assert.throws(()=>reportPath(path.join(dir,'report.txt')),/INVALID_REPORT_PATH/);
  fs.mkdirSync(path.join(dir,'nested.json'));assert.throws(()=>reportPath(path.join(dir,'nested.json')),/REPORT_PATH_EXISTS/);
  if(process.platform!=='win32'){
   fs.symlinkSync(path.join(dir,'target.json'),path.join(dir,'link.json'));assert.throws(()=>reportPath(path.join(dir,'link.json')),/REPORT_PATH_EXISTS/);
   fs.symlinkSync(dir,path.join(dir,'linkdir'));assert.throws(()=>reportPath(path.join(dir,'linkdir','a.json')),/UNSAFE_REPORT_DIRECTORY/);
  }
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('read-only report safety fields remain zero and no evidence verification is claimed',()=>{
 const r=health();for(const k of ['fields_written','existing_records_changed','records_inserted','records_deleted','records_merged','opportunities_changed','fec_records_changed','external_requests'])assert.equal(r[k],0,k);
 for(const k of ['authorized_to_write','source_quality_independently_verified','evidence_externally_verified','contact_delivery_verified','outreach_authorized','monitoring_scheduler_configured','independent_fec_or_opportunity_table_audit'])assert.equal(r[k],false,k);
});
