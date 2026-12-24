import {test} from 'node:test';
import assert from 'node:assert/strict';
import {repositoryDependencies,buildAudit,options as auditOptions,SQL} from '../scripts/contact-enrichment/coverage5b.mjs';
import {loadBaseline,monitorSnapshot,rowsHash,sha} from '../scripts/contact-enrichment/monitor5d1.mjs';
import {options,offlineBaseline,nameKey,hostKey,phoneKey,emailKey,scanSignals,integritySnapshot,run,PRIOR_MONITOR_SHA256,MAX_PAIR_INCIDENCES} from '../scripts/contact-enrichment/monitor5d2.mjs';

import {options as reviewOptions,offlineBaseline as reviewBaseline,classifyUrl,contextCues,reviewSnapshot,run as reviewRun,PRIOR_INTEGRITY_SHA256,PAGE_SIZE,scanReview} from '../scripts/contact-enrichment/monitor5d3.mjs';

const deps=repositoryDependencies(),production=loadBaseline(),day='2026-12-23T12:00:00.000Z',SOURCE='sourced_company_directory';
const C=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'];
const mk=(id,props={})=>({id,external_id:'manual:'+id,source:'manual',name:null,vendor_name:null,website:null,email:null,phone:null,...props});
const rows=[
 ...deps.items.map(({profile:p},i)=>({id:i+3,external_id:p.external_id,source:deps.config.source,
  name:p.name,vendor_name:p.name,website:p.website,phone:p.phone,email:p.email,category:p.category??'Political services',
  notes_text:JSON.stringify({directory_profile:p.external_id,source_url:p.source_url,field_sources:p.field_sources,
   contact_delivery_verified:false,fec_identity_status:'not_linked',entity_type:p.entity_type,committee_id:p.committee_id,identity_basis:p.identity_basis,
   identity_source_url:p.identity_source_url,contact_purpose:p.contact_purpose}),updated:'fixture',version:'1'})),
 mk(1,{name:'Excluded private record',website:'N/A',phone:'212-555-9999',email:'excluded-private@example.com'}),
 mk(2,{name:'Different excluded private record',website:'http://127.0.0.1/private-secret',phone:'212-555-9998',email:'excluded-private2@example.com'})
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
test('production integrity and baseline pins are exact; offline mode performs no scan',()=>{
 const r=reviewBaseline(production);
 assert.equal(PRIOR_INTEGRITY_SHA256,'86aa5c8a477985d884fc096608c87536ca136c7d60eaae1c5c31e3db8f20dbc6');
 assert.equal(r.expected_source_integrity_sha256,PRIOR_INTEGRITY_SHA256);
 assert.equal(r.expected_resources,1000);assert.equal(r.expected_rows,1002);assert.equal(r.expected_excluded_rows,2);
 assert.equal(r.database_connections,0);assert.equal(r.live_baseline_verified,false);assert.equal(r.website_review_performed,false);
});
test('CLI accepts only read modes and bounded queue selectors',()=>{
 assert.deepEqual(reviewOptions([]),{mode:'live',queue:null,page:1});
 assert.deepEqual(reviewOptions(['--queue=excluded','--page=2']),{mode:'live',queue:'excluded',page:2});
 assert.equal(reviewOptions(['--baseline']).mode,'baseline');assert.equal(reviewOptions(['--help']).mode,'help');
 for(const args of [['--apply'],['--rebase'],['--fetch'],['--queue=x'],['--page=1'],['--queue=directory','--page=0'],['--queue=all','--page=01'],['--queue=all','--page=1000'],['--queue=all','--queue=excluded'],['--queue=all','--page=1','--page=2'],['--baseline','--queue=all'],['--show-urls']])assert.throws(()=>reviewOptions(args));
});
test('URL classify distinguishes absent, placeholder, malformed, unsafe and accepted syntax',()=>{
 const examples=[
  [null,'missing_null'],['  ','blank'],[42,'non_string'],['x'.repeat(2049),'overlength'],['N/A','placeholder_token'],
  ['www.firmname.com','missing_scheme'],['file:///tmp/data','scheme_not_http'],['https:firmname.com','noncanonical_http_syntax'],
  ['https://bad host.com','control_or_internal_whitespace'],['https://','malformed_url'],['https:///firmname.com','noncanonical_http_syntax'],
  ['https://u:p@firmname.com','credentials_in_url'],['https://firmname.com:444','nondefault_port'],
  ['http://127.0.0.1/','ip_literal'],['http://[::1]/','ip_literal'],['https://box.internal','nonpublic_hostname'],
  ['https://example.com','reserved_example_hostname'],['https://sub.example.org','reserved_example_hostname'],
  ['https://firmname.com.','trailing_dot'],['https://bad_name.com','invalid_hostname_syntax'],
  ['http://firmname.com/','public_http_syntax'],['https://firmname.com/path?q=x','public_https_syntax'],
  ['https://bücher.com','public_https_syntax'],['https://firmname.com:443','public_https_syntax']
 ];
 for(const [value,reason] of examples)assert.equal(classifyUrl(value),reason);
});
test('synthetic excluded website reasons reconcile exactly to prior unmatched rows',()=>{
 const r=review();
 assert.equal(r.live_baseline_verified,true);assert.equal(r.prior_integrity_fingerprint_matches,true);
 assert.equal(r.website_review.directory.rows,1000);assert.equal(r.website_review.directory.prior_matchable_rows,1000);
 assert.equal(r.website_review.excluded.rows,2);assert.equal(r.website_review.excluded.prior_nonblank_unmatchable_rows,2);
 assert.deepEqual(r.website_review.excluded.classification_counts,{placeholder_token:1,ip_literal:1});
 assert.equal(r.review_queue.excluded.rows,2);assert.equal(r.provenance_review.excluded_rows_not_subject_to_directory_policy,2);
 assert.equal(r.exit_code,2);assert.equal(r.authorized_to_write,false);assert.equal(r.external_requests,0);
 assert.ok(has(r,'EXCLUDED_ROW_UNMATCHABLE_VALUE_REVIEW_REQUIRED'));assert.ok(has(r,'EXCLUDED_WEBSITE_REVIEW_REQUIRED'));
});
test('all applicable source checks partition correctly; missing contacts are not themselves evidence faults',()=>{
 const r=review(),p=r.provenance_review.directory;
 assert.equal(p.rows,1000);assert.equal(p.applicable_fields,2000+222+a.coverage.phone+a.coverage.email);
 assert.equal(p.applicable_fields,p.syntax_accepted_fields+p.missing_fields+p.invalid_fields);
 assert.equal(p.metadata_unreadable_or_malformed_rows,0);
 assert.equal(p.original_manifest_contact_source_differences,0);
 assert.equal(r.review_queue.directory.provenance_review_rows,p.review_rows);
});
test('default aggregate output contains no raw row ids, names, websites or contacts',()=>{
 const r=review(),str=JSON.stringify(r);
 for(const raw of ['excluded-private@example.com','Excluded private record','127.0.0.1','private-secret','"row_id"','"review_ref"','"private_queue_page"','"external_id":"directory:'])assert.ok(!str.includes(raw),raw);
});
test('explicit private page includes limited row IDs and fixed reasons, no raw values',()=>{
 const r=review(rows,reviewOptions(['--queue=excluded']));
 const q=r.private_queue_page;assert.equal(q.shareable,false);assert.equal(q.total_rows,2);assert.equal(q.page_size,PAGE_SIZE);
 assert.deepEqual(q.entries.map(x=>x.row_id),['1','2']);
 assert.deepEqual(q.entries.map(x=>x.website_classification),['placeholder_token','ip_literal']);
 const str=JSON.stringify(q);for(const raw of ['private-secret','127.0.0.1','Excluded private record','excluded-private@example.com','manual:'])assert.ok(!str.includes(raw));
});
test('page selection and timestamp do not affect aggregate digests',()=>{
 const r=review(),q=review([...rows].reverse(),reviewOptions(['--queue=excluded']),'2026-12-24T00:00:00.000Z');
 assert.equal(r.website_provenance_monitor_sha256,q.website_provenance_monitor_sha256);
 assert.equal(r.review_queue.queue_sha256,q.review_queue.queue_sha256);
});
test('queue page beyond available results fails closed',()=>{
 assert.throws(()=>review(rows,reviewOptions(['--queue=excluded','--page=2'])),/QUEUE_PAGE_OUT_OF_RANGE/);
});
test('missing and blank excluded websites are not forced into directory provenance policy',()=>{
 const r=review(rows.map(row=>row.id===1?{...row,website:null}:row.id===2?{...row,website:' '}:row));
 assert.equal(r.review_queue.excluded.rows,0);assert.equal(r.website_review.excluded.prior_nonblank_unmatchable_rows,0);
 assert.equal(r.provenance_review.excluded_rows_not_subject_to_directory_policy,2);
 assert.equal(r.live_baseline_verified,false);assert.ok(has(r,'SCANNED_ROWS_FINGERPRINT_DRIFT'));
});
test('invalid excluded ID never leaks through explicit queue',()=>{
 const r=review(changed(1,x=>({...x,id:'private-identity-not-a-db-id'})),reviewOptions(['--queue=excluded']));
 assert.equal(r.private_queue_page.entries.find(x=>x.website_classification==='placeholder_token').row_id,null);
 assert.ok(!JSON.stringify(r).includes('private-identity-not-a-db-id'));
});
test('directory website drift and URL classification produce one row with multiple reasons',()=>{
 const id=rows[0].id,r=review(changed(id,x=>({...x,website:'not a valid url'})),reviewOptions(['--queue=directory']));
 assert.ok(has(r,'DATA_QUALITY_REGRESSION'));assert.equal(r.live_baseline_verified,false);
 const e=r.private_queue_page.entries.find(x=>x.row_id===String(id));assert.ok(e.website_review);
 assert.ok(e.reasons.includes('website:manifest_value_differs'));
 assert.ok(!JSON.stringify(r).includes('not a valid url'));
});
test('source metadata unreadable is held with missing applicable source fields',()=>{
 const id=rows[0].id,r=review(changed(id,x=>({...x,notes_text:'not json private string'})),reviewOptions(['--queue=directory']));
 assert.equal(r.provenance_review.directory.metadata_unreadable_or_malformed_rows,1);
 const e=r.private_queue_page.entries.find(x=>x.row_id===String(id));assert.ok(e.provenance_review);
 assert.ok(e.reasons.includes('provenance:source_url:missing_null'));
 assert.ok(!JSON.stringify(r).includes('not json private string'));
});
test('missing source on populated contact is a provenance hold',()=>{
 const row=rows.find(x=>x.source===SOURCE&&x.email),r=review(changed(row.id,x=>updateNotes(x,n=>delete n.field_sources.email)),reviewOptions(['--queue=directory']));
 const e=r.private_queue_page.entries.find(x=>x.row_id===String(row.id));
 assert.ok(e.reasons.includes('provenance:email:missing_null'));assert.ok(e.reasons.includes('provenance:inherited_email_provenance_missing_or_invalid'));
});
test('cross-host, syntactically accepted source is not automatically a provenance failure',()=>{
 const row=rows.find(x=>x.source===SOURCE&&x.email),r=review(changed(row.id,x=>updateNotes(x,n=>{n.field_sources.email='https://alternate-source-business.com/contact';})));
 assert.equal(r.provenance_review.directory.original_manifest_contact_source_differences,1);
 assert.equal(r.provenance_review.directory.review_rows,review().provenance_review.directory.review_rows);
});
test('rejected source URL syntax is counted even if prior hostname policy accepts it',()=>{
 const row=rows.find(x=>x.source===SOURCE&&x.email),r=review(changed(row.id,x=>updateNotes(x,n=>{n.field_sources.email='https://bad_name.com/contact';})),reviewOptions(['--queue=directory']));
 const e=r.private_queue_page.entries.find(x=>x.row_id===String(row.id));assert.ok(e.reasons.includes('provenance:email:invalid_hostname_syntax'));
});
test('changed prior integrity fingerprint on otherwise pinned snapshot raises critical warning',()=>{
 const r=review(rows,reviewOptions([]),day,'0'.repeat(64));assert.equal(r.live_baseline_verified,true);
 assert.equal(r.prior_integrity_fingerprint_matches,false);assert.equal(r.status,'critical_review_required');assert.ok(has(r,'PRIOR_INTEGRITY_PIN_MISMATCH'));
});
test('invalid directory scope withholds all review queues and coverage',()=>{
 const r=review(rows.slice(1),reviewOptions(['--queue=all']));
 assert.equal(r.ok,false);assert.equal(r.status,'inventory_scope_invalid');assert.equal(r.review_queue,null);assert.equal(r.coverage,null);
 assert.equal(r.website_review,null);assert.equal(r.private_queue_page,undefined);
});
test('prior website counts must match exactly',()=>{
 const p=structuredClone(prior);p.duplicate_scan.signal_groups.website_host.nonblank_unmatchable_rows.excluded=99;
 assert.throws(()=>scanReview(deps,rows,p),/PRIOR_WEBSITE_COUNTS_MISMATCH/);
});
test('large review queues are deterministically paginated; full totals retained',()=>{
 const added=Array.from({length:110},(_,i)=>mk(2000+i,{website:'unknown'})),r=review([...rows,...added],reviewOptions(['--queue=excluded','--page=2']));
 assert.equal(r.review_queue.excluded.rows,112);assert.equal(r.private_queue_page.total_pages,2);
 assert.equal(r.private_queue_page.entries.length,12);assert.equal(r.private_queue_page.total_rows,112);
});
test('transaction uses only prior bounded read-only SQL and rolls back',async()=>{
 const c=client(),r=await reviewRun(c,deps,b,day,expected,expectedIntegrity);
 assert.deepEqual(c.calls,[SQL.begin,SQL.statement,SQL.lock,SQL.idle,SQL.timezone,SQL.schema,SQL.inventory,SQL.rollback]);
 assert.equal(r.website_review_performed,true);
});
test('query failure and schema drift are sanitized; rollback attempted',async()=>{
 const c=client({failAt:SQL.inventory});await assert.rejects(reviewRun(c,deps,b,day,expected,expectedIntegrity),/READ_ONLY_DATABASE_QUERY_FAILED/);
 assert.equal(c.calls.at(-1),SQL.rollback);
 const d=client({columns:[...C,'tenant_id']});await assert.rejects(reviewRun(d,deps,b,day,expected,expectedIntegrity),/UNEXPECTED_VENDOR_SCHEMA/);
 assert.equal(d.calls.at(-1),SQL.rollback);assert.ok(!d.calls.includes(SQL.inventory));
});
test('rollback failure cannot emit successful report',async()=>{
 await assert.rejects(reviewRun(client({rollbackFailure:true}),deps,b,day,expected,expectedIntegrity),/READ_ONLY_ROLLBACK_UNCONFIRMED/);
});

test('policy, hiring, support, press and document cues are informational and do not undo reviewed evidence',()=>{
 assert.deepEqual(contextCues('https://firmname.com/privacy-policy/'),['possible_policy_or_legal_context']);
 assert.deepEqual(contextCues('https://firmname.com/careers/job-description.pdf'),['possible_hiring_context','document_source']);
 assert.deepEqual(contextCues('https://firmname.com/support/press-kit'),['possible_support_context','possible_press_context']);
 assert.deepEqual(contextCues('not a URL'),[]);
 const before=review(),row=rows.find(x=>x.source===SOURCE&&x.email);
 const r=review(changed(row.id,x=>updateNotes(x,n=>{n.field_sources.email='https://alternate-source-business.com/privacy-policy/';})));
 assert.equal(r.provenance_review.directory.review_rows,before.provenance_review.directory.review_rows);
 assert.ok(r.provenance_review.directory.contact_source_context_cue_counts.possible_policy_or_legal_context>=1);
 assert.equal(r.policy.source_context_cues_are_informational,true);
});
