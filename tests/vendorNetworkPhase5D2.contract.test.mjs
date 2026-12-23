import {test} from 'node:test';
import assert from 'node:assert/strict';
import {repositoryDependencies,buildAudit,options as auditOptions,SQL} from '../scripts/contact-enrichment/coverage5b.mjs';
import {loadBaseline,monitorSnapshot,rowsHash,sha} from '../scripts/contact-enrichment/monitor5d1.mjs';
import {options,offlineBaseline,nameKey,hostKey,phoneKey,emailKey,scanSignals,integritySnapshot,run,PRIOR_MONITOR_SHA256,MAX_PAIR_INCIDENCES} from '../scripts/contact-enrichment/monitor5d2.mjs';

const deps=repositoryDependencies(),production=loadBaseline(),day='2026-12-23T12:00:00.000Z',SOURCE='sourced_company_directory';
const C=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'];
const mk=(id,props={})=>({id,external_id:'manual:'+id,source:'manual',name:null,vendor_name:null,website:null,email:null,phone:null,...props});
const directory=(id,external_id,props={})=>mk(id,{external_id,source:SOURCE,...props});
const mini={items:[{profile:{external_id:'directory:a'},category:'mail'},{profile:{external_id:'directory:b'},category:'consultants'},{profile:{external_id:'directory:c'},category:'businesses'}]};
const signalRows=[
 directory(1,'directory:a',{name:'Café & Co., LLC',vendor_name:'Café and Co Inc.',website:'https://www.actualvendor.com/services',phone:'+1 (202) 555-0167 ext 12',email:'INFO@actualvendor.com'}),
 directory(2,'directory:b',{name:'Cafe and Co',vendor_name:'Cafe & Co. Ltd.',website:'http://actualvendor.com/contact',phone:'202.555.0167',email:'info@actualvendor.com'}),
 directory(3,'directory:c',{name:'Different Entity',website:'https://othercompany.com',phone:'415-555-0166',email:'contact@othercompany.com'}),
 mk(4,{name:'Separate alias',website:'https://actualvendor.com/',phone:'202-555-0167',email:'other@actualvendor.com'}),
 mk(5,{name:'Different Entity Inc.',email:'contact@othercompany.com'}),
 mk(6,{name:'Completely unrelated',email:'other@actualvendor.com'})
];
const rows=[
 ...deps.items.map(({profile:p},i)=>({id:i+3,external_id:p.external_id,source:deps.config.source,
  name:p.name,vendor_name:p.name,website:p.website,phone:p.phone,email:p.email,category:p.category??'Political services',
  notes_text:JSON.stringify({directory_profile:p.external_id,source_url:p.source_url,field_sources:p.field_sources,
   contact_delivery_verified:false,fec_identity_status:'not_linked',entity_type:p.entity_type,committee_id:p.committee_id,identity_basis:p.identity_basis,
   identity_source_url:p.identity_source_url,contact_purpose:p.contact_purpose}),updated:'fixture',version:'1'})),
 mk(1,{name:'Excluded private record',phone:'212-555-9999',email:'excluded-private@example.com'}),
 mk(2,{name:'Different excluded private record',phone:'212-555-9998',email:'excluded-private2@example.com'})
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

test('source monitor pin is exact operator-observed 5D.1 digest; offline mode is nonlive',()=>{
 const r=offlineBaseline(production);
 assert.equal(PRIOR_MONITOR_SHA256,'3d3832314b3cd156117d9f7089e466bbc829e5089351a10a278f51d6d1a04afe');
 assert.equal(r.source_monitor_sha256,PRIOR_MONITOR_SHA256);assert.equal(r.expected_resources,1000);assert.equal(r.expected_rows,1002);
 assert.equal(r.database_connections,0);assert.equal(r.live_baseline_verified,false);assert.equal(r.duplicate_baseline_established,false);
 assert.equal(r.policy.raw_identity_output,false);assert.equal(r.authorized_to_write,false);
});
test('CLI rejects write, merge, identity export, override and rebaseline switches',()=>{
 assert.equal(options([]),'live');assert.equal(options(['--baseline']),'baseline');assert.equal(options(['--help']),'help');
 for(const args of [['--apply'],['--merge'],['--list'],['--show-identities'],['--rebase'],['--baseline','--help'],['--expected-plan=x'],['--output=x']])
  assert.throws(()=>options(args),/UNSUPPORTED_READ_ONLY_OPTION/);
});
test('name normalization handles Unicode, ampersands, apostrophes, punctuation and legal suffixes only as candidates',()=>{
 assert.equal(nameKey('  Café & Co., LLC '),nameKey('Cafe and Company Inc.'));
 assert.equal(nameKey("O’Malley Strategies, L.L.C."),'omalley strategies');
 assert.equal(nameKey('Acme & Sons P.L.L.C.'),'acme and sons');
 assert.equal(nameKey('Acme Strategy Group'),'acme strategy group');
 assert.notEqual(nameKey('Acme East'),nameKey('Acme West'));
 assert.equal(nameKey('L.L.C.'),null);assert.equal(nameKey(null),null);
});
test('website comparison ignores www, scheme and path but never guesses root domains or follows redirects',()=>{
 assert.equal(hostKey('https://www.actualvendor.com/path?x=1'),'actualvendor.com');
 assert.equal(hostKey('http://actualvendor.com/other'),'actualvendor.com');
 assert.notEqual(hostKey('https://campaign.actualvendor.com/'),hostKey('https://actualvendor.com/'));
 for(const v of ['https://127.0.0.1/','http://localhost/','https://name:pw@actualvendor.com/','https://example.com/','https://a.internal/','file:///etc/passwd','nonsense'])assert.equal(hostKey(v),null);
});
test('phone and email normalization is conservative, exact, and does not guess aliases',()=>{
 assert.equal(phoneKey('+1 (202) 555-0167 ext. 12'),'2025550167');assert.equal(phoneKey('202.555.0167'),'2025550167');
 assert.equal(phoneKey('855-WIN-VOTE'),'8559468683');assert.equal(phoneKey('1111111111'),null);assert.equal(phoneKey('unknown'),null);
 assert.equal(emailKey(' INFO@actualvendor.com '),'info@actualvendor.com');
 assert.notEqual(emailKey('info+sales@actualvendor.com'),emailKey('info@actualvendor.com'));
 assert.equal(emailKey('a@b'),null);assert.equal(emailKey(null),null);
});
test('one row cannot collide with itself through duplicate name aliases or missing values',()=>{
 const r=scanSignals(mini,[directory(1,'directory:a',{name:'Example Inc.',vendor_name:'Example LLC'}),mk(4),mk(5)]);
 assert.equal(r.unique_candidate_pairs,0);assert.equal(r.total_pair_incidences,0);
});
test('signals detect cross-category, directory-to-excluded and excluded-only pairs without double counting',()=>{
 const r=scanSignals(mini,signalRows);
 assert.equal(r.pair_analysis_completed,true);
 assert.equal(r.unique_candidate_pairs,5);
 assert.deepEqual(r.candidates.pairs_by_scope,{directory_only:1,directory_to_excluded:3,excluded_only:1});
 assert.equal(r.candidates.cross_category_directory_pairs,1);
 assert.equal(r.candidates.pairs_by_class.multiple_signals,4);
 assert.equal(r.candidates.pairs_by_class.email_only,1);
 assert.equal(r.signal_groups.phone.unique_pairs,3);
 assert.equal(r.signal_groups.website_host.unique_pairs,3);
 assert.equal(r.signal_groups.email.unique_pairs,3);
 assert.equal(r.signal_groups.normalized_name.unique_pairs,2);
 assert.equal(r.candidates.distinct_participating_rows,6);
 assert.equal(r.candidates.participating_rows_by_category.excluded,3);
 assert.equal(Object.values(r.candidates.pairs_by_signal_pattern).reduce((s,n)=>s+n,0),5);
});
test('overlapping alias groups count pair incidence separately from unique pairs',()=>{
 const r=scanSignals(mini,[directory(1,'directory:a',{name:'First',vendor_name:'Second'}),directory(2,'directory:b',{name:'Second',vendor_name:'First'})]);
 assert.equal(r.signal_groups.normalized_name.groups,2);assert.equal(r.signal_groups.normalized_name.pair_incidences,2);
 assert.equal(r.signal_groups.normalized_name.unique_pairs,1);assert.equal(r.unique_candidate_pairs,1);
 assert.equal(r.candidates.pairs_by_class.name_only,1);
});
test('external ID matching is case-sensitive with surrounding whitespace removed',()=>{
 const r=scanSignals(mini,[mk(4,{external_id:'shared'}),mk(5,{external_id:' shared '}),mk(6,{external_id:'Shared'})]);
 assert.equal(r.signal_groups.external_id.groups,1);
 assert.equal(r.candidates.pairs_by_class.external_id_overlap,1);
 assert.equal(r.candidates.scope_by_class.external_id_overlap.excluded_only,1);
});
test('invalid and overlength values are counted without becoming keys or exposing contents',()=>{
 const r=scanSignals(mini,[mk(4,{phone:42,email:'invalid',website:'http://127.0.0.1/',name:'LLC',vendor_name:'x'.repeat(2049)}),mk(5,{phone:42,email:'invalid',website:'http://127.0.0.1/',name:'LLC'})]);
 assert.equal(r.unique_candidate_pairs,0);
 for(const k of ['phone','email','website_host','normalized_name'])assert.equal(r.signal_groups[k].nonblank_unmatchable_rows.excluded,2);
 assert.ok(!JSON.stringify(r).includes('127.0.0.1'));assert.ok(!JSON.stringify(r).includes('manual:'));
});
test('pair cap preserves exact group and incidence counts, withholds incomplete unique pair totals',()=>{
 const many=Array.from({length:500},(_,i)=>mk(i+100,{name:'Identical Entity'}));
 const r=scanSignals(mini,many);
 assert.ok(r.total_pair_incidences>MAX_PAIR_INCIDENCES);
 assert.equal(r.signal_groups.normalized_name.groups,1);assert.equal(r.signal_groups.normalized_name.pair_incidences,500*499/2);
 assert.equal(r.pair_analysis_completed,false);assert.equal(r.unique_candidate_pairs,null);
 assert.equal(r.signal_groups.normalized_name.unique_pairs,null);assert.equal(r.candidates,null);
});
test('duplicate primary IDs and unknown sourced identities fail closed before pair analysis',()=>{
 assert.throws(()=>scanSignals(mini,[mk(4),mk(4)]),/AMBIGUOUS_ROW_IDS/);
 assert.throws(()=>scanSignals(mini,[directory(4,'unknown')]),/AMBIGUOUS_DIRECTORY_SCOPE/);
});
test('same-snapshot 5D.1 baseline revalidation and report digest stable under row order and elapsed time',()=>{
 const r=inspect(),reversed=inspect([...rows].reverse(),'2026-12-24T00:00:00.000Z');
 assert.equal(r.baseline_monitor_sha256,expected);assert.equal(r.live_baseline_verified,true);
 assert.equal(r.duplicate_scan_performed,true);assert.equal(r.duplicate_scan.scanned_rows,1002);
 assert.equal(r.coverage.current.total,1000);assert.equal(r.resources_preserved,1000);
 assert.equal(r.integrity_monitor_sha256,reversed.integrity_monitor_sha256);assert.notEqual(r.checked_at,reversed.checked_at);
 assert.equal(sha(Object.fromEntries(Object.entries(r).filter(([k])=>k!=='integrity_monitor_sha256'&&k!=='checked_at'))),r.integrity_monitor_sha256);
 assert.equal(r.confirmed_duplicate_entities,null);assert.equal(r.duplicate_baseline_established,false);
 assert.ok(!JSON.stringify(r).includes('excluded-private'));assert.ok(!JSON.stringify(r).includes('directory:web:'));
});
test('wrong prior monitor digest is critical even on a matching synthetic baseline',()=>{
 const r=inspect(rows,day,PRIOR_MONITOR_SHA256);assert.equal(r.live_baseline_verified,false);
 assert.equal(r.severity,'critical');assert.ok(has(r,'PRIOR_MONITOR_PIN_MISMATCH'));
});
test('cross-scope new duplicate contact is reported as a candidate without exposing the contact',()=>{
 const copy=structuredClone(rows),dir=copy.find(r=>r.source===SOURCE&&r.phone);
 copy.at(-1).phone=dir.phone;
 const r=inspect(copy);
 assert.equal(r.live_baseline_verified,false);assert.equal(r.inventory_matches_baseline,true);assert.equal(r.scanned_rows_match_baseline,false);
 assert.ok(r.duplicate_scan.candidates.pairs_by_scope.directory_to_excluded>=1);
 assert.ok(has(r,'DIRECTORY_TO_EXCLUDED_CANDIDATES_REVIEW_REQUIRED'));
 assert.equal(r.fields_written,0);assert.equal(r.records_merged,0);
 assert.ok(!JSON.stringify(r).includes(dir.phone));
});
test('duplicate external IDs on excluded rows are critical even though directory coverage is unchanged',()=>{
 const copy=structuredClone(rows);copy.at(-1).external_id=copy.at(-2).external_id;
 const r=inspect(copy);assert.equal(r.severity,'critical');assert.ok(has(r,'EXTERNAL_ID_OVERLAP_REVIEW_REQUIRED'));
 assert.equal(r.baseline_monitor_status,'drift_review_required');
});
test('inherited coverage regressions retain critical status',()=>{
 const copy=structuredClone(rows),dir=copy.find(r=>r.source===SOURCE&&r.email);
 dir.email=null;const r=inspect(copy);assert.equal(r.severity,'critical');
 assert.ok(r.alerts.some(a=>a.origin==='5D.1'&&a.code==='CONTACT_COVERAGE_REGRESSION'));
});
test('invalid inventory withholds duplicate scan and coverage; no false healthy result',()=>{
 for(const r of [rows.slice(1),[...rows,{...rows[0]}],[...rows,directory(99999,'new-directory')]]){
  const result=inspect(r);assert.equal(result.status,'inventory_scope_invalid');assert.equal(result.ok,false);
  assert.equal(result.duplicate_scan_performed,false);assert.equal(result.duplicate_scan,null);assert.equal(result.coverage,null);
 }
});
test('excessive pair incidences lead to critical review, without hiding exact signal group totals',()=>{
 const copy=structuredClone(rows);
 for(let i=0;i<500;i++)copy.push(mk(10000+i,{name:'Common Synthetic Name'}));
 const r=inspect(copy);assert.equal(r.exit_code,2);assert.equal(r.severity,'critical');assert.ok(has(r,'PAIR_ANALYSIS_LIMIT_EXCEEDED'));
 assert.equal(r.duplicate_scan.unique_candidate_pairs,null);
});
test('live transaction performs exact read-only SQL once and rolls back before returning',async()=>{
 const c=client(),r=await run(c,deps,b,day,expected);
 assert.equal(r.live_baseline_verified,true);
 assert.deepEqual(c.calls,[SQL.begin,SQL.statement,SQL.lock,SQL.idle,SQL.timezone,SQL.schema,SQL.inventory,SQL.rollback]);
 assert.equal(r.database_connections,1);assert.equal(r.fields_written,0);
});
test('invalid schema, read failure, and rollback failure stop without leaking raw errors',async()=>{
 for(const c of [client({columns:[...C,'workspace_id']}),client({failAt:SQL.inventory}),client({columns:C.filter(x=>x!=='notes')})]){
  await assert.rejects(run(c,deps,b,day,expected),/UNEXPECTED_VENDOR_SCHEMA|READ_ONLY_DATABASE_QUERY_FAILED/);
  assert.equal(c.calls.at(-1),SQL.rollback);
 }
 const c=client({rollbackFailure:true});
 await assert.rejects(run(c,deps,b,day,expected),/READ_ONLY_ROLLBACK_UNCONFIRMED/);
 assert.equal(c.calls.filter(q=>q===SQL.rollback).length,1);
});
test('no signals and no baseline drift produce a genuinely healthy result',()=>{
 // Fully synthetic manifest-shaped fixture. Do not claim it is production.
 const synthetic={...deps,items:deps.items.map((x,i)=>{
  const website='https://fixture-'+(i+1)+'.example.org/';
  return {...x,profile:{...x.profile,name:'Fixture Vendor '+(i+1),website,source_url:website,phone:null,email:null,field_sources:{website}}};
 })};
 const clean=synthetic.items.map(({profile:p},i)=>({
  id:i+3,external_id:p.external_id,source:SOURCE,name:p.name,vendor_name:p.name,website:p.website,phone:null,email:null,category:p.category??'Political services',
  notes_text:JSON.stringify({directory_profile:p.external_id,source_url:p.source_url,field_sources:p.field_sources,contact_delivery_verified:false,fec_identity_status:'not_linked',
  entity_type:p.entity_type,committee_id:p.committee_id,identity_basis:p.identity_basis,identity_source_url:p.identity_source_url,contact_purpose:p.contact_purpose}),
  updated:'fixture',version:'1'
 }));
 clean.push(mk(1),mk(2));
 const audit=buildAudit(synthetic,clean,auditOptions(['--summary']));
 const baseline={...structuredClone(production),inventory_sha256:audit.inventory_sha256,all_scanned_rows_sha256:rowsHash(clean),coverage:coverage(audit.coverage),
  by_category:Object.fromEntries(Object.entries(audit.by_category).map(([k,v])=>[k,coverage(v)])),
  by_cohort:Object.fromEntries(Object.entries(audit.by_cohort).map(([k,v])=>[k,coverage(v)]))};
 const m=monitorSnapshot(synthetic,clean,baseline,day);assert.equal(m.healthy,true);
 const r=integritySnapshot(synthetic,clean,baseline,day,m.monitor_sha256);
 assert.equal(r.ok,true);assert.equal(r.healthy,true);assert.equal(r.exit_code,0);assert.equal(r.status,'integrity_healthy');
 assert.equal(r.duplicate_scan.unique_candidate_pairs,0);assert.equal(r.review_required,false);assert.deepEqual(r.alerts,[]);
});
