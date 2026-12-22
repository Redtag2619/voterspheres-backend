import {test} from 'node:test';
import assert from 'node:assert/strict';
import {options,publicStartingUrl,run,SQL} from '../scripts/contact-enrichment/recovery5a.mjs';

function fixture(){
  const profiles=Array.from({length:4},(_,i)=>({
    external_id:'directory:'+i,name:'Organization '+i,website:i===3?null:'https://org'+i+'.org/',
    category:'Political services',entity_type:i===3?'organization':'business',
    source_url:'https://source.org/',committee_id:null,identity_basis:'website',
    identity_source_url:'https://source.org/',contact_purpose:'general_business',
    field_sources:i===3?{}:{website:'https://source.org/'}
  }));
  const m={source:'fixture',profiles};
  const businessCategories={'directory:0':'mail','directory:1':'consultants','directory:2':'businesses'};
  const rows=profiles.map((p,i)=>({id:i+1,external_id:p.external_id,source:m.source,
    name:p.name,vendor_name:p.name,category:p.category,website:p.website,
    phone:i===1||i===2?'202-555-0123':null,email:i===2?'info@org2.org':i===3?'info@org3.org':null,
    notes_text:JSON.stringify({...p,directory_profile:p.external_id,fec_identity_status:'not_linked',contact_delivery_verified:false}),
    updated:'baseline',version:'6'}));
  const columns=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'];
  const deps={m,businessCategories,audit:(m,_,rows)=>{
    const scoped=rows.filter(r=>m.profiles.some(p=>p.external_id===r.external_id)&&r.source===m.source);
    const has=v=>typeof v==='string'&&!!v.trim();
    return {summary:{held:0,coverage:{total:scoped.length,phone:scoped.filter(r=>has(r.phone)).length,email:scoped.filter(r=>has(r.email)).length,
      both:scoped.filter(r=>has(r.phone)&&has(r.email)).length,neither:scoped.filter(r=>!has(r.phone)&&!has(r.email)).length}}};
  }};
  const client={rows,columns,calls:[],async query(q){
    this.calls.push(q);
    assert.ok(Object.values(SQL).includes(q),'Unexpected SQL: '+q);
    assert.doesNotMatch(q,/\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|CREATE|DROP|COMMIT)\b/i);
    if(q===SQL.schema)return {rows:this.columns.map(column_name=>({column_name}))};
    if(q===SQL.inventory){if(this.fail)throw Error('injected');return {rows:structuredClone(this.rows)};}
    return {};
  }};
  return {client,deps};
}
test('read-only transaction, reconciled coverage and scope',async()=>{
  const {client,deps}=fixture(),old=structuredClone(client.rows);
  const r=await run(client,[],deps);
  assert.equal(r.coverage.total,4);assert.equal(r.coverage.phone,2);assert.equal(r.coverage.email,2);
  assert.equal(r.coverage.both,1);assert.equal(r.coverage.neither,1);
  assert.equal(r.coverage.phone_only,1);assert.equal(r.coverage.email_only,1);
  assert.equal(r.coverage.incomplete,3);assert.equal(r.coverage.missing_phone,2);assert.equal(r.coverage.missing_email,2);
  assert.equal(r.coverage.website_missing,1);assert.equal(r.coverage.website_needs_review,1);
  assert.equal(r.selected_records,1);assert.equal(r.records[0].category,'mail');
  assert.equal(r.records[0].website.status,'manifest_match_unverified');
  assert.equal(r.records[0].website.externally_verified,false);
  assert.equal(r.fields_written,0);assert.equal(r.mode,'read only');assert.equal(r.phase4_baseline_matches,false);
  assert.equal(r.research_gate,'review_required');
  assert.equal(client.calls[0],SQL.begin);assert.equal(client.calls.at(-1),SQL.rollback);
  assert.deepEqual(client.rows,old);
  assert.ok(!JSON.stringify(r).includes('202-555-0123'));
  assert.ok(!JSON.stringify(r).includes('info@org'));
  assert.ok(!JSON.stringify(r).includes('notes_text'));
});
test('summary retains counts and suppresses records',async()=>{
  const {client,deps}=fixture(),r=await run(client,['--summary'],deps);
  assert.equal(r.selected_records,1);assert.ok(!Object.hasOwn(r,'records'));
});
for(const [scope,n] of [['neither',1],['missing-phone',2],['missing-email',2],['incomplete',3]]){
  test('scope '+scope,async()=>{const {client,deps}=fixture();assert.equal((await run(client,['--scope='+scope],deps)).selected_records,n);});
}
for(const cat of ['mail','consultants','businesses','organizations']){
  test('category '+cat,async()=>{const {client,deps}=fixture();const r=await run(client,['--scope=incomplete','--category='+cat],deps);assert.ok(r.records.every(x=>x.category===cat));assert.equal(r.coverage.total,4);});
}
test('inventory fingerprint stable across views and changed by row revision',async()=>{
  const {client,deps}=fixture(),p=await run(client,[],deps);
  assert.match(p.inventory_sha256,/^[a-f0-9]{64}$/);
  assert.equal((await run(client,['--scope=incomplete','--summary'],deps)).inventory_sha256,p.inventory_sha256);
  client.rows.reverse();
  assert.equal((await run(client,[],deps)).inventory_sha256,p.inventory_sha256);
  client.rows[0].version='7';
  assert.notEqual((await run(client,[],deps)).inventory_sha256,p.inventory_sha256);
});
test('unrelated records excluded from scope',async()=>{
  const {client,deps}=fixture();client.rows.push({...client.rows[0],id:91,external_id:'other',source:'other'});
  const r=await run(client,[],deps);assert.equal(r.scope.non_manifest_rows_excluded,1);assert.equal(r.coverage.total,4);
});
for(const [label,mutate,hold] of [
  ['blank phone',c=>c.rows[0].phone=' ','blank_non_null_contact'],
  ['renamed vendor',c=>c.rows[0].name='wrong','directory_identity_drift'],
  ['bad notes',c=>c.rows[0].notes_text='bad','metadata_unreadable'],
  ['website drift',c=>c.rows[0].website='https://wrong.org','website_requires_identity_review'],
  ['unsafe website',c=>c.rows[0].website='http://127.0.0.1','website_requires_identity_review'],
  ['prior phone source',c=>{const n=JSON.parse(c.rows[0].notes_text);n.field_sources.phone='https://source.org/';c.rows[0].notes_text=JSON.stringify(n);},'missing_phone_with_prior_source'],
  ['source drift',c=>{const n=JSON.parse(c.rows[0].notes_text);n.field_sources.website='https://wrong.org/';c.rows[0].notes_text=JSON.stringify(n);},'website_provenance_mismatch']
]){
  test('hold '+label,async()=>{const {client,deps}=fixture();mutate(client);const r=await run(client,[],deps);
    assert.ok(r.records[0].hold_reasons.includes(hold));assert.equal(r.selected_research_holds,1);assert.equal(r.research_gate,'review_required');assert.equal(r.fields_written,0);});
}
for(const [label,mutate] of [
  ['missing record',c=>c.rows.pop()],
  ['duplicate identity',c=>c.rows.push({...c.rows[0],id:19})],
  ['duplicate ID',c=>c.rows[1].id=c.rows[0].id],
  ['wrong source',c=>c.rows[0].source='wrong'],
  ['wrong schema',c=>c.columns=c.columns.filter(x=>x!=='notes')],
  ['tenant scope',c=>c.columns.push('firm_id')],
  ['workspace scope',c=>c.columns.push('workspace_id')],
  ['tenant ID scope',c=>c.columns.push('tenant_id')],
  ['query failure',c=>c.fail=true],
  ['wrong contact type',c=>c.rows[0].phone=123],
  ['row limit',c=>c.rows=Array.from({length:10001},(_,id)=>({...c.rows[0],id}))]
]){
  test('fail closed '+label,async()=>{const {client,deps}=fixture();mutate(client);await assert.rejects(run(client,[],deps));assert.equal(client.calls.at(-1),SQL.rollback);});
}
test('audit disagreement stops report',async()=>{
  const {client,deps}=fixture(),orig=deps.audit;deps.audit=(...a)=>{const r=orig(...a);r.summary.coverage.neither++;return r;};
  await assert.rejects(run(client,[],deps),/coverage disagree/);assert.equal(client.calls.at(-1),SQL.rollback);
});
test('audit holds reported',async()=>{
  const {client,deps}=fixture(),orig=deps.audit;deps.audit=(...a)=>{const r=orig(...a);r.summary.held=1;return r;};
  assert.equal((await run(client,[],deps)).prior_audit_held,1);
});
for(const args of [['--apply'],['--undo'],['--expected-plan='+'a'.repeat(64)],['--force'],['--summary','--summary'],['--scope=all'],['--category=other'],['--output=file'],['mail'],['--scope=neither','--scope=incomplete']]){
  test('reject '+args.join(' '),async()=>{const {client,deps}=fixture();assert.throws(()=>options(args));await assert.rejects(run(client,args,deps));assert.equal(client.calls.length,0);});
}
for(const url of ['javascript:alert(1)','http://localhost','http://127.0.0.1/','http://[::1]/','https://user:secret@public.org/','https://private.internal/','https://org.org:444/','https://org.org/abc\nxyz','file:///etc/passwd','https://example.test/']){
  test('reject URL '+url,()=>assert.equal(publicStartingUrl(url),null));
}
test('public URL strips query and fragment and is normalized',()=>assert.equal(publicStartingUrl('https://ORG.org/contact?secret=123#foo'),'https://org.org/contact'));
