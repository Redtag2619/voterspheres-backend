import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildAudit,options,publicStartingUrl,validateBaseline,repositoryDependencies,run,SQL,BASELINE_SHA256,EXPECTED_COUNTS} from '../scripts/contact-enrichment/coverage5b.mjs';
const cfg=JSON.parse(readFileSync(new URL('../scripts/contact-enrichment/coverage5b-baseline.json',import.meta.url),'utf8'));
const manifests=cfg.manifests.map(p=>JSON.parse(readFileSync(new URL('../data/'+p.file,import.meta.url),'utf8')));
const deps=repositoryDependencies();
const rows=()=>[
  ...deps.items.map(({profile:p},i)=>({id:i+3,external_id:p.external_id,source:cfg.source,
    name:p.name,vendor_name:p.name,website:p.website,phone:p.phone,email:p.email,category:p.category??'Political services',
    notes_text:JSON.stringify({directory_profile:p.external_id,source_url:p.source_url,field_sources:p.field_sources,
      contact_delivery_verified:false,fec_identity_status:'not_linked',entity_type:p.entity_type,committee_id:p.committee_id,
      identity_basis:p.identity_basis,identity_source_url:p.identity_source_url,contact_purpose:p.contact_purpose}),
    updated:'fixture',version:'1'})),
  {id:1,external_id:'manual:1',source:'manual',email:'excluded-private@example.com',phone:'555-123-1234'},
  {id:2,external_id:'manual:2',source:'manual',email:'excluded-private2@example.com',phone:'555-123-1235'}
];
const cols=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'];
const mock=(rs=rows(),c=cols)=>({calls:[],async query(q){
  this.calls.push(q);assert.ok(Object.values(SQL).includes(q),'Unexpected SQL');
  if(q===SQL.schema)return {rows:c.map(column_name=>({column_name}))};
  if(q===SQL.inventory)return {rows:structuredClone(rs)};
  return {};
}});
const report=(rs,args=[])=>buildAudit(deps,rs,options(args));
const target=(rs,id)=>rs.find(x=>x.external_id===id);
const record=(re,id)=>re.records.find(x=>x.external_id===id);
const notes=(r,mutator)=>{const n=JSON.parse(r.notes_text);mutator(n);r.notes_text=JSON.stringify(n);};
const pickMissing=(rs,field)=>rs.find(x=>x.source===cfg.source&&x[field]===null);
const batch94Id=deps.items.find(x=>x.batch===94).profile.external_id;

test('all 28 reviewed manifests and 1,000 unique baseline classifications validate',()=>{
  assert.equal(deps.items.length,1000);assert.equal(new Set(deps.items.map(x=>x.profile.external_id)).size,1000);
  assert.equal(cfg.manifests.length,28);assert.deepEqual(cfg.expected_categories,EXPECTED_COUNTS);
  assert.ok(deps.items.every(x=>x.batch>=67&&x.batch<=94));
});
test('configuration tampering or category edits fail closed',()=>{
  const changed=structuredClone(cfg);changed.businessCategories[deps.items[0].profile.external_id]='mail';
  changed.expected_total=999;
  assert.throws(()=>validateBaseline(changed,manifests),/configuration changed/);
});
test('each historical manifest independently pinned',()=>{
  for(let i=0;i<manifests.length;i++){
    const altered=structuredClone(manifests);altered[i].profiles[0].name='Drift';
    assert.throws(()=>validateBaseline(cfg,altered),new RegExp('Batch '+cfg.manifests[i].batch));
  }
});
test('actual repository manifests independently reconcile contact presence and every category/cohort',()=>{
  const rs=rows(),r=report(rs);
  const scoped=rs.filter(x=>x.source===cfg.source);
  const p=x=>typeof x.phone==='string'&&x.phone.trim().length>0,e=x=>typeof x.email==='string'&&x.email.trim().length>0;
  assert.equal(r.baseline_sha256,BASELINE_SHA256);assert.equal(r.coverage.total,1000);
  assert.equal(r.coverage.phone,scoped.filter(p).length);assert.equal(r.coverage.email,scoped.filter(e).length);
  assert.equal(r.coverage.both,scoped.filter(x=>p(x)&&e(x)).length);
  assert.equal(r.coverage.neither,scoped.filter(x=>!p(x)&&!e(x)).length);
  assert.deepEqual(Object.fromEntries(Object.entries(r.by_category).map(([k,v])=>[k,v.total])),EXPECTED_COUNTS);
  assert.deepEqual(Object.values(r.by_cohort).map(x=>x.total),[773,104,104,19]);
  assert.equal(r.scope.total_vendor_rows_scanned,1002);assert.equal(r.scope.non_manifest_rows_excluded,2);
  assert.equal(r.coverage.website_present,1000);assert.equal(r.by_cohort.batch94.both,19);
  assert.equal(r.coverage.coverage_pct.phone,r.coverage.phone/10);
  assert.equal(r.records,undefined);
});
test('uses changed live contact fields instead of manifest values and historical deltas',()=>{
  const rs=rows(),base=report(rs);
  const r=pickMissing(rs,'email');r.email='new-coverage-unique@business.example.com';
  notes(r,n=>{n.field_sources.email='https://'+new URL(r.website).hostname+'/contact';});r.version='2';
  const changed=report(rs,['--scope=all']);
  assert.equal(changed.coverage.email,base.coverage.email+1);
  assert.equal(record(changed,r.external_id).email_state,'present_format_ok');
  assert.notEqual(changed.inventory_sha256,base.inventory_sha256);
  assert.equal(changed.batch67_delta_from_phase4.email,base.batch67_delta_from_phase4.email+1);
});
test('filter scopes reconcile and fingerprint is independent of sorting/selection',()=>{
  const rs=rows(),base=report(rs);
  for(const [scope,key] of [['neither','neither'],['missing-phone','missing_phone'],['missing-email','missing_email'],['incomplete','incomplete'],['review','research_holds'],['website-review','website_needs_review']]){
    const r=report(rs,['--scope='+scope]);assert.equal(r.selected_records,base.coverage[key]);assert.equal(r.records.length,r.selected_records);
    assert.equal(r.inventory_sha256,base.inventory_sha256);
  }
  for(const category of Object.keys(EXPECTED_COUNTS)){
    const re=report(rs,['--scope=all','--category='+category]);
    assert.equal(re.records.length,EXPECTED_COUNTS[category]);assert.ok(re.records.every(x=>x.category===category));
  }
  assert.equal(report([...rs].reverse()).inventory_sha256,base.inventory_sha256);
  assert.equal(report(rs,['--summary','--scope=all']).records,undefined);
});
test('blank vs null vs malformed retained and excluded from research-ready queue',()=>{
  const rs=rows(),p=pickMissing(rs,'phone'),e=pickMissing(rs.filter(x=>x!==p),'email'),bad=target(rs,batch94Id);
  p.phone='   ';e.email='not-an-email';bad.phone='0000000000';
  const re=report(rs,['--scope=all']);
  assert.equal(record(re,p.external_id).phone_state,'blank');
  assert.equal(record(re,e.external_id).email_state,'present_format_review');
  assert.equal(record(re,bad.external_id).phone_state,'present_format_review');
  for(const r of [p,e,bad])assert.equal(record(re,r.external_id).research_status,'review_required');
});
test('website review identifies missing, nonpublic and changed websites, prints trusted manifest URL only',()=>{
  const rs=rows(),[a,b,c]=rs;
  a.website=null;b.website='http://127.0.0.1/api?token=PRIVATE_TOKEN';c.website='https://other-real-site.com/?secret=PRIVATE_TOKEN';
  const re=report(rs,['--scope=website-review']);
  assert.equal(record(re,a.external_id).website.status,'missing');
  assert.equal(record(re,b.external_id).website.status,'invalid_or_nonpublic');
  assert.equal(record(re,c.external_id).website.status,'differs_from_manifest');
  assert.ok([a,b,c].every(x=>record(re,x.external_id).research_status==='review_required'));
  assert.ok(!JSON.stringify(re).includes('PRIVATE_TOKEN'));
});
test('website hygiene rejects unsafe URL patterns without network access',()=>{
  for(const u of ['ftp://example.com','http://127.0.0.1','http://[::1]','https://localhost','https://www.example.com','https://x.internal','https://u:p@real.com','https://real.com:444/','https://real.com/a b'])assert.equal(publicStartingUrl(u),null,u);
  assert.equal(publicStartingUrl('https://real.com/contact?x=secret#form'),'https://real.com/contact');
});
test('identity, organization metadata and source provenance drift held separately',()=>{
  const rs=rows(),a=rs[0],b=rs.find(x=>x.external_id.startsWith('directory:fec:')),c=target(rs,batch94Id);
  a.name='Different';notes(b,n=>{n.committee_id='C00000000';});notes(c,n=>{delete n.field_sources.email;});
  const re=report(rs,['--scope=review']);
  assert.ok(record(re,a.external_id).hold_reasons.includes('directory_identity_drift'));
  assert.ok(record(re,b.external_id).hold_reasons.includes('metadata_identity_mismatch'));
  assert.ok(record(re,c.external_id).hold_reasons.includes('email_provenance_missing_or_invalid'));
});
test('malformed metadata, verified flag drift and original contact lost require review',()=>{
  const rs=rows(),a=rs[0],b=rs[1],c=target(rs,batch94Id);
  a.notes_text='not json';notes(b,n=>{n.contact_delivery_verified=true;});c.email=null;
  const re=report(rs,['--scope=review']);
  assert.ok(record(re,a.external_id).hold_reasons.includes('metadata_unreadable'));
  assert.ok(record(re,b.external_id).hold_reasons.includes('contact_verification_metadata_changed'));
  assert.ok(record(re,c.external_id).hold_reasons.includes('email_missing_with_prior_evidence'));
});
test('shared contacts normalized, reviewed, and raw values absent from report',()=>{
  const rs=rows(),[a,b]=rs;
  a.phone='+1 (212) 555-8765';b.phone='212-555-8765 ext. 12';
  a.email='SHARED-SECRET@business.example.com';b.email='shared-secret@business.example.com';
  for(const r of [a,b])notes(r,n=>{n.field_sources.email='https://'+new URL(r.website).hostname+'/contact';n.field_sources.phone=n.field_sources.email;});
  const re=report(rs,['--scope=shared-contact']);
  for(const r of [a,b]){const z=record(re,r.external_id);assert.deepEqual(z.shared_contact,{phone:true,email:true});assert.equal(z.research_status,'review_required');}
  const serialized=JSON.stringify(re);assert.ok(!serialized.toLowerCase().includes('shared-secret'));assert.ok(!serialized.includes('555-8765'));assert.ok(!serialized.includes('notes_text'));
});
test('manual research candidate ordering and scope distinguish null only from holds',()=>{
  const rs=rows(),re=report(rs,['--scope=incomplete']);
  for(const r of re.records.filter(r=>r.research_status==='ready_for_manual_research')){
    assert.ok(!r.hold_reasons.length);assert.ok(r.phone_state==='missing_null'||r.email_state==='missing_null');
  }
  assert.equal(re.selected_research_ready,re.coverage.research_ready_records);
  assert.equal(re.selected_research_holds,re.records.filter(r=>r.hold_reasons.length>0).length);
  assert.equal(re.coverage.no_contact_research_ready,re.records.filter(r=>r.priority==='P1_both_missing').length);
});
test('unknown sourced identities, duplicate identities and missing baseline records blocked',()=>{
  const rs=rows();assert.throws(()=>report(rs.slice(1)),/identity missing/);
  assert.throws(()=>report([...rs,{...rs[0],id:2001}]),/identity ambiguous/);
  assert.throws(()=>report([...rs,{...rs[0],external_id:'directory:web:unexpected.com',id:2001}]),/Unexpected sourced/);
  assert.throws(()=>report([...rs,{...rs[0],external_id:'manual:extra',source:'manual'}]),/Duplicate or missing vendor ID/);
  const wrong=rows();wrong[0].source='manual';assert.throws(()=>report(wrong),/source mismatch/);
});
test('extra non-directory rows excluded but count drift visible',()=>{
  const rs=rows(),a=report(rs);rs.push({id:2000,source:'manual',external_id:'manual:3'});
  const b=report(rs);assert.equal(b.scope.non_directory_row_delta,1);assert.equal(b.coverage.total,1000);
  assert.equal(b.inventory_sha256,a.inventory_sha256);
});
test('strictly read-only SQL and successful rollback',async()=>{
 const client=mock(),re=await run(client,['--summary'],deps);
 assert.deepEqual(client.calls,[SQL.begin,SQL.statement,SQL.lock,SQL.idle,SQL.timezone,SQL.schema,SQL.inventory,SQL.rollback]);
 assert.equal(re.fields_written,0);assert.equal(re.existing_records_changed,0);assert.equal(re.external_requests,0);
 assert.equal(re.opportunities_changed,0);assert.equal(re.fec_records_changed,0);
});
for(const field of ['firm_id','tenant_id','workspace_id']){
 test('rejects '+field+' scope before inventory',async()=>{
  const client=mock(rows(),[...cols,field]);
  await assert.rejects(run(client,[],deps),/tenant scope/);
  assert.ok(!client.calls.includes(SQL.inventory));assert.equal(client.calls.at(-1),SQL.rollback);
 });
}
test('missing schema and read error roll back',async()=>{
 const client=mock(rows(),cols.slice(1));await assert.rejects(run(client,[],deps),/Unexpected vendor schema/);assert.equal(client.calls.at(-1),SQL.rollback);
 const failure=mock();const q=failure.query;failure.query=async function(s){if(s===SQL.inventory)throw new Error('read error');return q.call(this,s);};
 await assert.rejects(run(failure,[],deps),/read error/);assert.equal(failure.calls.at(-1),SQL.rollback);
});
test('row cap and unexpected contact types blocked',()=>{
 const rs=rows();assert.throws(()=>report(Array(10001).fill(rs[0])),/safety limit/);
 rs[0].phone=123;assert.throws(()=>report(rs),/contact column type/);
});
test('write or unknown options rejected before database access',async()=>{
 for(const args of [['--apply'],['--force'],['--expected-plan=123'],['--summary','--summary'],['--scope=typo'],['--category=bad'],['--output=foo']]){
  const client=mock();await assert.rejects(run(client,args,deps));assert.deepEqual(client.calls,[]);
 }
});
