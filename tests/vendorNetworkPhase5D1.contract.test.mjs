import {test} from 'node:test';
import assert from 'node:assert/strict';
import {repositoryDependencies,buildAudit,options as auditOptions,SQL} from '../scripts/contact-enrichment/coverage5b.mjs';
import {loadBaseline,options,monitorSnapshot,run,offlineBaseline,rowsHash,sha,MONITOR_BASELINE_SHA256} from '../scripts/contact-enrichment/monitor5d1.mjs';

const deps=repositoryDependencies(),production=loadBaseline(),day='2026-12-23T12:00:00.000Z';
const C=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'];
const baselineRows=()=>[
 ...deps.items.map(({profile:p},i)=>({id:i+3,external_id:p.external_id,source:deps.config.source,
  name:p.name,vendor_name:p.name,website:p.website,phone:p.phone,email:p.email,category:p.category??'Political services',
  notes_text:JSON.stringify({directory_profile:p.external_id,source_url:p.source_url,field_sources:p.field_sources,
   contact_delivery_verified:false,fec_identity_status:'not_linked',entity_type:p.entity_type,committee_id:p.committee_id,identity_basis:p.identity_basis,
   identity_source_url:p.identity_source_url,contact_purpose:p.contact_purpose}),updated:'fixture',version:'1'})),
 {id:1,external_id:'manual:1',source:'manual',email:'excluded-private@example.com',phone:'212-555-9999'},
 {id:2,external_id:'manual:2',source:'manual',email:'excluded-private2@example.com',phone:'212-555-9998'}
];
const audit=rows=>buildAudit(deps,rows,auditOptions(['--summary']));
const fields=Object.keys(production.coverage);
const contactCoverage=c=>Object.fromEntries(fields.map(k=>[k,k==='at_least_one'?c.total-c.neither:c[k]]));
const categoryOf=new Map(deps.items.map(x=>[x.profile.external_id,x.category]));
const profileOf=new Map(deps.items.map(x=>[x.profile.external_id,x.profile]));
const rows=baselineRows();
// Add a few synthetic contacts solely to test regression of previously enriched fields.
for(const category of Object.keys(production.by_category)){
 const r=rows.find(r=>categoryOf.get(r.external_id)===category&&r.phone===null&&r.email===null);
 assert.ok(r,category);
 r.phone='209-555-'+String(r.id).padStart(4,'0');r.email='info@fixture-only-'+r.id+'.example.com';
 const n=JSON.parse(r.notes_text);n.field_sources.phone=r.website;n.field_sources.email=r.website;r.notes_text=JSON.stringify(n);
 r.version='2';
}
const a=audit(rows);
const b={...structuredClone(production),inventory_sha256:a.inventory_sha256,all_scanned_rows_sha256:rowsHash(rows),
 coverage:contactCoverage(a.coverage),by_category:Object.fromEntries(Object.entries(a.by_category).map(([k,v])=>[k,contactCoverage(v)])),
 by_cohort:Object.fromEntries(Object.entries(a.by_cohort).map(([k,v])=>[k,contactCoverage(v)])),
 quality:Object.fromEntries(Object.keys(production.quality).map(k=>[k,k==='shared_phone_groups'?a.shared_contact_groups.phone:k==='shared_email_groups'?a.shared_contact_groups.email:a.coverage[k]]))};
const inspect=(r=rows,baseline=b,now=day)=>monitorSnapshot(deps,r,baseline,now);
const copy=()=>structuredClone(rows);
const added=r=>r.find(x=>x.version==='2');
const metadata=(r,fn)=>{const n=JSON.parse(r.notes_text);fn(n);r.notes_text=JSON.stringify(n);};
const has=(r,code)=>r.alerts.some(x=>x.code===code);
function client({initial=rows,columns=C,failAt=null,rollbackFailure=false}={}){
 return {calls:[],async query(sql){
  this.calls.push(sql);assert.ok(Object.values(SQL).includes(sql),'SQL not in read-only allowlist');
  if(sql===SQL.rollback&&rollbackFailure)throw Error('private rollback failure');
  if(sql===failAt)throw Error('private query failure');
  if(sql===SQL.schema)return {rows:columns.map(column_name=>({column_name}))};
  if(sql===SQL.inventory)return {rows:structuredClone(initial)};
  return {};
 }};
}

test('production baseline matches exact 5C.6 audit and all category/cohort totals',()=>{
 assert.equal(sha(production),MONITOR_BASELINE_SHA256);
 assert.equal(production.source_audit_sha256,'6afec3bac6ac8b3fd9370810485c43e578e4d17db71924564d07b8c29404d579');
 assert.equal(production.inventory_sha256,'af3d1d0f6689815efb77c2e32b58342669bc002ee2c5c43f1a8d76ff64e14cfa');
 assert.equal(production.all_scanned_rows_sha256,'fee70af7edf1ff262608935b3e39f4216c74a6da4ecfc6cd23f7d648c6e05668');
 assert.equal(production.coverage.total,1000);assert.equal(production.coverage.at_least_one,938);assert.equal(production.coverage.missing_phone+production.coverage.missing_email,558);
 assert.equal(production.by_category.consultants.neither,33);assert.equal(production.by_cohort.batch67.neither,62);
 assert.ok(Object.isFrozen(production.coverage));
 for(const field of fields)for(const group of [production.by_category,production.by_cohort])
  assert.equal(Object.values(group).reduce((sum,x)=>sum+x[field],0),production.coverage[field]);
});
test('CLI has no write, scope, rebaseline, credential or output flags',()=>{
 assert.equal(options([]),'live');assert.equal(options(['--baseline']),'baseline');assert.equal(options(['--help']),'help');
 for(const flags of [['--apply'],['--live'],['--rebase'],['--force'],['--baseline','--baseline'],['--expected-plan=x'],['--scope=all'],['--output=x'],['--manifest=x']])
  assert.throws(()=>options(flags),/UNSUPPORTED_READ_ONLY_OPTION/);
 const r=offlineBaseline(production);assert.equal(r.database_connections,0);assert.equal(r.baseline_verified_against_live_database,false);
});
test('unchanged snapshot is healthy, aggregate-only, deterministic across row order and timestamps',()=>{
 const r=inspect();assert.equal(r.status,'baseline_healthy');assert.equal(r.exit_code,0);assert.equal(r.healthy,true);
 assert.equal(r.snapshot_unchanged,true);assert.equal(r.coverage_unchanged,true);assert.equal(r.quality_unchanged,true);
 assert.equal(r.resources_preserved,1000);assert.equal(r.excluded_rows,2);assert.deepEqual(r.alerts,[]);
 assert.equal(r.fields_written,0);assert.equal(r.auto_rebaseline,false);assert.equal(r.authorized_to_write,false);
 assert.equal(r.monitor_sha256,inspect([...rows].reverse(),b,'2026-12-24T00:00:00.000Z').monitor_sha256);
 assert.notEqual(r.checked_at,inspect(rows,b,'2026-12-24T00:00:00.000Z').checked_at);
 assert.ok(!JSON.stringify(r).includes('fixture-only'));assert.ok(!JSON.stringify(r).includes('excluded-private'));
 assert.ok(!JSON.stringify(r).includes('directory:web:'));
});
test('production pins never label the synthetic inventory healthy',()=>{
 const r=inspect(rows,production);assert.equal(r.healthy,false);assert.equal(r.exit_code,2);assert.equal(r.snapshot_unchanged,false);
});
test('same-coverage metadata or row-version change is flagged as fingerprint drift',()=>{
 const r=copy();added(r).updated='new time';const result=inspect(r);
 assert.equal(result.status,'drift_review_required');assert.equal(result.coverage_unchanged,true);assert.equal(result.inventory_matches_baseline,false);
 assert.ok(has(result,'DIRECTORY_INVENTORY_FINGERPRINT_DRIFT'));assert.ok(has(result,'SCANNED_ROWS_FINGERPRINT_DRIFT'));
});
test('excluded row drift is distinct from directory inventory drift',()=>{
 const r=copy();r.at(-1).phone='202-555-0199';const result=inspect(r);
 assert.equal(result.inventory_matches_baseline,true);assert.equal(result.scanned_rows_match_baseline,false);
 assert.equal(result.status,'drift_review_required');assert.equal(result.coverage_unchanged,true);
 assert.ok(!has(result,'DIRECTORY_INVENTORY_FINGERPRINT_DRIFT'));assert.ok(has(result,'SCANNED_ROWS_FINGERPRINT_DRIFT'));
});
test('excluded row count change warns without treating it as a new directory resource',()=>{
 const r=copy();r.push({id:99999,external_id:'manual:extra',source:'manual'});
 const result=inspect(r);assert.equal(result.resources_preserved,1000);assert.equal(result.excluded_rows,3);assert.equal(result.severity,'warning');
 assert.ok(has(result,'SCANNED_SCOPE_COUNT_DRIFT'));
});
test('contact regression is critical even when the lost value had been added after original manifests',()=>{
 const r=copy();const t=added(r);t.email=null;metadata(t,n=>delete n.field_sources.email);
 const result=inspect(r);assert.equal(result.status,'critical_review_required');assert.equal(result.coverage.delta.email,-1);
 assert.equal(result.coverage.delta.both,-1);assert.ok(has(result,'CONTACT_COVERAGE_REGRESSION'));
 assert.equal(result.quality.current.research_holds,b.quality.research_holds);
 assert.ok(result.alerts.some(x=>x.code==='CONTACT_COVERAGE_REGRESSION'&&x.scope==='category'));
});
test('offsetting coverage changes across categories cannot hide a category regression',()=>{
 const r=copy(),t=added(r),category=categoryOf.get(t.external_id);
 const u=r.find(x=>categoryOf.has(x.external_id)&&categoryOf.get(x.external_id)!==category&&x.phone&&x.email===null);
 assert.ok(u);t.email=null;metadata(t,n=>delete n.field_sources.email);
 u.email='added@fixture-offset.example.com';metadata(u,n=>n.field_sources.email=u.website);
 const result=inspect(r);assert.equal(result.coverage.delta.email,0);assert.equal(result.coverage.delta.both,0);
 assert.equal(result.severity,'critical');assert.ok(result.alerts.some(x=>x.code==='CONTACT_COVERAGE_REGRESSION'&&x.scope==='category'&&x.group===category));
});
test('valid new contact is a reviewable improvement rather than an automatic rebaseline',()=>{
 const r=copy(),t=r.find(x=>categoryOf.has(x.external_id)&&x.email===null);
 t.email='added@fixture-improvement.example.com';metadata(t,n=>n.field_sources.email=t.website);
 const result=inspect(r);assert.equal(result.coverage.delta.email,1);assert.equal(result.status,'drift_review_required');
 assert.equal(result.auto_rebaseline,false);assert.ok(has(result,'COVERAGE_CHANGED_REVIEW_REQUIRED'));
});
test('bad contact syntax, duplicate directory contact or missing provenance produces a quality alert',()=>{
 for(const change of [
  r=>{added(r).email='not-an-email';},
  r=>{const targets=r.filter(x=>x.version==='2');targets[0].phone=targets[1].phone;},
  r=>metadata(added(r),n=>delete n.field_sources.email),
  r=>{added(r).website='https://example.com/';}
 ]){
  const r=copy();change(r);const result=inspect(r);
  assert.equal(result.severity,'critical');assert.ok(has(result,'DATA_QUALITY_REGRESSION'));
 }
});
test('missing, unexpected, duplicate, wrong-source, invalid-row and duplicate primary ID failures withhold coverage',()=>{
 for(const change of [
  r=>{r.splice(0,1);},
  r=>{r.push({id:98765,source:'sourced_company_directory',external_id:'directory:web:unknown.invalid'});},
  r=>{r.push({...r[0],id:98765});},
  r=>{r[0].source='manual';},
  r=>{r[0].phone=42;},
  r=>{r[1].id=r[0].id;}
 ]){
  const r=copy();change(r);const result=inspect(r);
  assert.equal(result.status,'inventory_scope_invalid');assert.equal(result.ok,false);assert.equal(result.exit_code,2);
  assert.equal(result.coverage,null);assert.ok(has(result,'DIRECTORY_SCOPE_INTEGRITY_FAILURE'));
  assert.ok(!JSON.stringify(result).includes('unknown.invalid'));
 }
});
test('scan cap never emits false healthy coverage',()=>{
 const result=inspect(Array(10001).fill({}));
 assert.equal(result.status,'inventory_scope_invalid');assert.equal(result.coverage,null);assert.ok(has(result,'SCAN_LIMIT_OR_INVALID_RESULT'));
});
test('bad baseline breakdown is rejected and matching fingerprints with different metrics cannot be healthy',()=>{
 const invalid=structuredClone(b);invalid.by_category.mail.phone++;
 assert.throws(()=>inspect(rows,invalid),/INVALID_BASELINE_BREAKDOWN/);
 const altered=structuredClone(b);altered.quality.research_holds+=1;
 const result=inspect(rows,altered);assert.equal(result.snapshot_unchanged,true);assert.equal(result.severity,'critical');
 assert.ok(has(result,'PINNED_SNAPSHOT_METRICS_MISMATCH'));
});
test('live monitor performs only bounded read-only queries and rolls back before returning',async()=>{
 const c=client(),r=await run(c,deps,b,day);assert.equal(r.healthy,true);
 assert.deepEqual(c.calls,[SQL.begin,SQL.statement,SQL.lock,SQL.idle,SQL.timezone,SQL.schema,SQL.inventory,SQL.rollback]);
 assert.equal(r.database_connections,1);
});
test('drift also rolls back and returns review exit code',async()=>{
 const r=copy();r.at(-1).phone='202-555-0199';const c=client({initial:r});
 const result=await run(c,deps,b,day);assert.equal(result.exit_code,2);assert.equal(c.calls.at(-1),SQL.rollback);
});
test('read and schema failures roll back and do not leak raw errors',async()=>{
 for(const c of [client({columns:[...C,'workspace_id']}),client({failAt:SQL.inventory}),client({columns:C.filter(x=>x!=='notes')})]){
  await assert.rejects(run(c,deps,b,day),/UNEXPECTED_VENDOR_SCHEMA|READ_ONLY_DATABASE_QUERY_FAILED/);
  assert.equal(c.calls.at(-1),SQL.rollback);
 }
});
test('rollback failure is fatal and does not emit successful report',async()=>{
 const c=client({rollbackFailure:true});await assert.rejects(run(c,deps,b,day),/READ_ONLY_ROLLBACK_UNCONFIRMED/);
 assert.equal(c.calls.filter(q=>q===SQL.rollback).length,1);
});
