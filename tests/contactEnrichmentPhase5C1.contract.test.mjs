import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildAudit,repositoryDependencies,options as auditOptions,SQL} from '../scripts/contact-enrichment/coverage5b.mjs';
import {PRODUCTION,options,batches,templateFor,makeReport,run} from '../scripts/contact-enrichment/priority5c1.mjs';
const deps=repositoryDependencies();
const cols=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'];
const baseline=()=>[
  ...deps.items.map(({profile:p},i)=>({id:i+3,external_id:p.external_id,source:deps.config.source,
    name:p.name,vendor_name:p.name,website:p.website,phone:p.phone,email:p.email,category:p.category??'Political services',
    notes_text:JSON.stringify({directory_profile:p.external_id,source_url:p.source_url,field_sources:p.field_sources,
      contact_delivery_verified:false,fec_identity_status:'not_linked',entity_type:p.entity_type,committee_id:p.committee_id,
      identity_basis:p.identity_basis,identity_source_url:p.identity_source_url,contact_purpose:p.contact_purpose}),
    updated:'fixture',version:'1'})),
  {id:1,external_id:'manual:1',source:'manual',email:'excluded-private@example.com',phone:'212-555-9999'},
  {id:2,external_id:'manual:2',source:'manual',email:'excluded-private2@example.com',phone:'212-555-9998'}
];
const audit=rows=>buildAudit(deps,rows,auditOptions(['--scope=neither']));
// Construct synthetic enrichment to match aggregate production counts. No
// contacts or IDs here claim to be recovered production values.
const goals={mail:[283,176,166,11],consultants:[234,196,167,42],businesses:[117,105,82,29],organizations:[167,99,78,34]};
function fixture(){
  const rows=baseline(),byId=new Map(rows.map(r=>[r.external_id,r]));
  for(const [category,[phone,email,both,neither]] of Object.entries(goals)){
    const group=deps.items.filter(x=>x.category===category).map(x=>byId.get(x.profile.external_id));
    const a=group.filter(r=>r.phone&&r.email),b=group.filter(r=>r.phone&&!r.email),c=group.filter(r=>!r.phone&&r.email),d=group.filter(r=>!r.phone&&!r.email);
    const dp=phone-a.length-b.length,de=email-a.length-c.length,db=both-a.length,dn=d.length-neither;
    let plan;
    for(let x=0;x<=dn&&!plan;x++)for(let y=0;y<=dn-x&&!plan;y++){
      const z=dn-x-y,ce=dp-x-y,bp=de-x-z;
      if(ce>=0&&ce<=c.length&&bp>=0&&bp<=b.length&&x+ce+bp===db)plan={x,y,z,ce,bp};
    }
    assert.ok(plan,category);
    function fill(r,field){
      assert.equal(r[field],null);
      r[field]=field==='phone'?'209-555-'+String(r.id).padStart(4,'0'):'info@synthetic-fixture-'+r.id+'.example.com';
      const n=JSON.parse(r.notes_text);n.field_sources[field]=r.website;r.notes_text=JSON.stringify(n);r.version='2';
    }
    for(const r of d.slice(0,plan.x)){fill(r,'phone');fill(r,'email');}
    for(const r of d.slice(plan.x,plan.x+plan.y))fill(r,'phone');
    for(const r of d.slice(plan.x+plan.y,dn))fill(r,'email');
    for(const r of c.slice(0,plan.ce))fill(r,'phone');
    for(const r of b.slice(0,plan.bp))fill(r,'email');
  }
  const a=audit(rows);
  const pin={...PRODUCTION,inventory_sha256:a.inventory_sha256};
  return {rows,a,pin};
}
const F=fixture();
const mock=(rows=F.rows,columns=cols)=>({calls:[],async query(q){
  this.calls.push(q);assert.ok(Object.values(SQL).includes(q),'Unexpected SQL');
  if(q===SQL.schema)return {rows:columns.map(column_name=>({column_name}))};
  if(q===SQL.inventory)return {rows:structuredClone(rows)};
  return {};
}});
const list=batches(F.a,F.pin),batch=list[0],template=()=>templateFor(batch,F.pin);
const day='2026-12-23';
function finding(r,field,value){
  const url=new URL(r.website);url.protocol='https:';url.pathname='/contact';url.search='';url.hash='';
  return {status:'found',value,source_url:url.href,checked_on:day,published_text:'Published office contact: '+value,organization_contact:true};
}
function preview(e,args=['--batch=mail-01','--evidence=fixture.json']){
  return makeReport(F.a,F.rows,options(args),F.pin,e,day);
}
test('synthetic production-shaped fixture matches every supplied aggregate',()=>{
  const c=F.a.coverage;
  for(const k of ['total','phone','email','both','neither'])assert.equal(c[k],PRODUCTION[k]);
  assert.equal(c.no_contact_research_ready,116);assert.equal(c.research_holds,0);
  assert.equal(F.a.scope.total_vendor_rows_scanned,1002);
  for(const [k,v] of Object.entries(goals))assert.deepEqual(['phone','email','both','neither'].map(x=>F.a.by_category[k][x]),v);
});
test('actual production fingerprint cannot be bypassed by aggregate counts',()=>{
  assert.throws(()=>batches(F.a),/fingerprint differs/);
  assert.throws(()=>batches(audit(baseline())),/fingerprint differs/);
});
test('complete 116-record worklist, 17 batches, unique membership, category boundaries',()=>{
  assert.equal(list.length,17);assert.equal(list.flatMap(b=>b.records).length,116);
  assert.equal(new Set(list.flatMap(b=>b.records.map(r=>r.external_id))).size,116);
  for(const b of list){assert.ok(b.count>=1&&b.count<=8);assert.ok(b.records.every(r=>r.category===b.category&&r.phone_state==='missing_null'&&r.email_state==='missing_null'));}
  assert.deepEqual(list.filter(b=>b.category==='mail').map(b=>b.count),[8,3]);
  assert.deepEqual(list.filter(b=>b.category==='consultants').map(b=>b.count),[8,8,8,8,8,2]);
  assert.deepEqual(list.filter(b=>b.category==='businesses').map(b=>b.count),[8,8,8,5]);
  assert.deepEqual(list.filter(b=>b.category==='organizations').map(b=>b.count),[8,8,8,8,2]);
});
test('queue order and fingerprints deterministic after input row reversal',()=>{
  assert.deepEqual(batches(audit([...F.rows].reverse()),F.pin),list);
});
test('summary exposes batch counts, excludes identities and contact values; batch exposes only research starting points',()=>{
  const r=makeReport(F.a,F.rows,options([]),F.pin);
  assert.equal(r.priority_records,116);assert.equal(r.missing_priority_fields,232);assert.equal(r.batch_list.length,17);
  assert.ok(r.batch_list.every(b=>!Object.hasOwn(b,'records')));
  assert.ok(!JSON.stringify(r).includes('excluded-private'));
  const page=makeReport(F.a,F.rows,options(['--batch=mail-01']),F.pin);
  assert.equal(page.selected_records,8);assert.equal(page.authorized_to_write,false);
  assert.equal(page.fields_written,0);assert.ok(!JSON.stringify(page).includes('notes_text'));
});
test('template contains exact identities, pinned hashes, no speculative evidence',()=>{
  const r=makeReport(F.a,F.rows,options(['--batch=mail-01','--template']),F.pin);
  assert.deepEqual(r.template,template());assert.ok(r.template.records.every(e=>e.phone.value===null&&e.email.value===null&&e.phone.status==='pending'));
  assert.equal(r.template.queue_sha256,batch.queue_sha256);
});
test('empty evidence preview writes zero and projects no coverage change',()=>{
  const r=preview(template());assert.equal(r.fields_proposed,0);assert.equal(r.finding_counts.pending,16);
  assert.equal(r.projected_coverage_if_later_approved.neither,116);assert.equal(r.authorized_to_write,false);
});
test('reviewed findings project one or both fields with exact source and do not authorize writes',()=>{
  const e=template();e.records[0].phone=finding(batch.records[0],'phone','(202) 555-0100');
  e.records[0].email=finding(batch.records[0],'email','Info@fictional-fixture.example.com');
  e.records[1].email=finding(batch.records[1],'email','contact@fictional-fixture2.example.com');
  const r=preview(e);
  assert.equal(r.vendors_proposed,2);assert.equal(r.fields_proposed,3);
  assert.equal(r.projected_coverage_if_later_approved.phone,802);assert.equal(r.projected_coverage_if_later_approved.email,578);
  assert.equal(r.projected_coverage_if_later_approved.both,494);assert.equal(r.projected_coverage_if_later_approved.neither,114);
  assert.equal(r.proposals[0].changes[0].to,'202-555-0100');assert.equal(r.proposals[0].changes[1].to,'info@fictional-fixture.example.com');
  assert.equal(r.evidence_externally_verified,false);assert.equal(r.fields_written,0);assert.equal(r.authorized_to_write,false);
  assert.equal(preview(e).proposal_sha256,r.proposal_sha256);
  const shuffled=structuredClone(e);shuffled.records.reverse();assert.equal(preview(shuffled).proposal_sha256,r.proposal_sha256);
});
test('not found and deferred explicitly retain null fields',()=>{
  const e=template();e.records[0].phone.status='not_found';e.records[0].email.status='deferred';
  const r=preview(e);assert.equal(r.finding_counts.not_found,1);assert.equal(r.finding_counts.deferred,1);assert.equal(r.fields_proposed,0);
  e.records[0].phone.value='202-555-0100';assert.throws(()=>preview(e),/Non-found finding/);
});
test('changed and duplicate identity, stale hash, omitted record, unknown fields rejected',()=>{
  for(const mutate of [
    e=>{e.inventory_sha256='0'.repeat(64)},e=>{e.queue_sha256='0'.repeat(64)},e=>{e.batch='mail-02'},
    e=>{e.records[0].id=999999},e=>{e.records.pop()},e=>{e.records[1].external_id=e.records[0].external_id},
    e=>{e.records[0].website='https://other.com/'},e=>{e.approved=true}
  ]){const e=template();mutate(e);assert.throws(()=>preview(e));}
});
test('rejects nonorganizational, personal and unconfirmed contact findings',()=>{
  for(const value of ['person.name@fictional-fixture.example.com','somebody@gmail.com','not-an-email']){
    const e=template();e.records[0].email=finding(batch.records[0],'email',value);assert.throws(()=>preview(e),/generic organizational inboxes/);
  }
  const e=template();e.records[0].phone=finding(batch.records[0],'phone','202-555-0100');e.records[0].phone.organization_contact=false;
  assert.throws(()=>preview(e),/organization-level/);
});
test('rejects unsafe, unrelated, query-bearing and insecure source URLs',()=>{
  for(const source of ['https://other.example.com/contact','http://127.0.0.1/','https://user:pass@other.com/','https://localhost/','https://other.com/']){
    const e=template();e.records[0].phone=finding(batch.records[0],'phone','202-555-0100');e.records[0].phone.source_url=source;assert.throws(()=>preview(e),/Source must/);
  }
  const e=template();e.records[0].phone=finding(batch.records[0],'phone','202-555-0100');
  const url=e.records[0].phone.source_url;
  for(const v of [url+'?token=secret',url+'#fragment',url.replace(/^https:/,'http:')]){e.records[0].phone.source_url=v;assert.throws(()=>preview(e),/Source must/);}
});
test('rejects unsupported phone forms, dates and missing displayed evidence',()=>{
  for(const value of ['000-000-0000','123','202-555-0100 x3','+44 1234567890']){
    const e=template();e.records[0].phone=finding(batch.records[0],'phone',value);assert.throws(()=>preview(e),/plain US/);
  }
  const e=template();e.records[0].phone=finding(batch.records[0],'phone','202-555-0100');
  for(const date of ['2026-12-22','2026-12-24','2026-02-30','today']){
    e.records[0].phone.checked_on=date;assert.throws(()=>preview(e),/checked_on/);
  }
  e.records[0].phone.checked_on=day;e.records[0].phone.published_text='general office contact';assert.throws(()=>preview(e),/exact displayed/);
});
test('duplicate contact against existing directory or excluded row is stopped without revealing other row',()=>{
  const e=template();e.records[0].phone=finding(batch.records[0],'phone','+1 (212) 555-9999');
  assert.throws(()=>preview(e),/Contact collision requires separate review/);
  const existing=F.rows.find(r=>r.phone&&/^209-555-\d{4}$/.test(r.phone));
  e.records[0].phone=finding(batch.records[0],'phone',existing.phone);assert.throws(()=>preview(e),/Contact collision/);
});
test('duplicate proposed contact within a batch is blocked',()=>{
  const e=template();
  for(let i=0;i<2;i++)e.records[i].email=finding(batch.records[i],'email','info@same-fixture.example.com');
  assert.throws(()=>preview(e),/Contact collision/);
});
test('metadata and row revision drift block entire inventory before research',()=>{
  const rows=structuredClone(F.rows);
  rows.find(r=>r.external_id===batch.records[0].external_id).version='999';
  assert.throws(()=>makeReport(audit(rows),rows,options(['--batch=mail-01']),F.pin),/fingerprint differs/);
  const altered=structuredClone(F.a);altered.records[0].phone_state='present_format_ok';
  assert.throws(()=>batches(altered,F.pin),/contact eligibility/);
  const changed=structuredClone(F.a);changed.coverage.research_holds=1;
  assert.throws(()=>batches(changed,F.pin),/Review gate/);
});
test('non-directory count drift blocks even if scoped inventory hash is unchanged',()=>{
  const rows=[...F.rows,{id:2000,external_id:'manual:extra',source:'manual'}];
  const a=audit(rows);assert.equal(a.inventory_sha256,F.pin.inventory_sha256);
  assert.throws(()=>batches(a,F.pin),/excluded-row count changed/);
});
test('unknown batch and unsupported options rejected',()=>{
  assert.throws(()=>makeReport(F.a,F.rows,options(['--batch=mail-99']),F.pin),/Unknown priority batch/);
  for(const args of [['--apply'],['--force'],['--expected-plan=abc'],['--inventory=abc'],['--template'],['--evidence=x'],['--summary','--batch=mail-01'],['--batch=mail-01','--template','--evidence=x'],['--batch=mail-01','--batch=mail-02']])assert.throws(()=>options(args));
});
test('read-only transaction and rollback; write options rejected before database access',async()=>{
  const c=mock();const r=await run(c,['--summary'],deps,F.pin);
  assert.equal(r.priority_records,116);assert.deepEqual(c.calls,[SQL.begin,SQL.statement,SQL.lock,SQL.idle,SQL.timezone,SQL.schema,SQL.inventory,SQL.rollback]);
  const w=mock();await assert.rejects(run(w,['--apply'],deps,F.pin),/read-only/);assert.deepEqual(w.calls,[]);
});
test('scope drift, schema mismatch, and failed read roll back',async()=>{
  for(const c of [mock(F.rows,cols.slice(1)),mock(F.rows,[...cols,'firm_id']),mock(F.rows.slice(1))]){
    await assert.rejects(run(c,[],deps,F.pin));assert.equal(c.calls.at(-1),SQL.rollback);
  }
  const c=mock();const q=c.query;c.query=async function(s){if(s===SQL.inventory)throw Error('read failed');return q.call(this,s)};
  await assert.rejects(run(c,[],deps,F.pin),/read failed/);assert.equal(c.calls.at(-1),SQL.rollback);
});
test('real production pin mismatch rolls back without any mutation',async()=>{
  const c=mock();await assert.rejects(run(c,[],deps),/fingerprint differs/);assert.equal(c.calls.at(-1),SQL.rollback);
});
