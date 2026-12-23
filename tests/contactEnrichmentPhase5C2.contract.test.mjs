import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildAudit,repositoryDependencies,options as auditOptions,SQL} from '../scripts/contact-enrichment/coverage5b.mjs';
import {PRODUCTION,batches,templateFor,previewEvidence} from '../scripts/contact-enrichment/priority5c1.mjs';
import {loadPins,loadEvidence,options,reconcile,run} from '../scripts/contact-enrichment/reconciliation5c2.mjs';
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

const sha=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const day='2026-12-23',list=batches(F.a,F.pin);
function found(r,value){
 const u=new URL(r.website);u.protocol='https:';u.pathname='/contact';u.search='';u.hash='';
 return {status:'found',value,source_url:u.href,checked_on:day,published_text:value,organization_contact:true};
}
function data(){
 const bundle=new Map(list.map(b=>[b.batch,templateFor(b,F.pin)]));
 for(const e of bundle.values())for(const r of e.records){r.phone.status='not_found';r.email.status='deferred';}
 const a=bundle.get(list[0].batch),b=bundle.get(list[1].batch);
 a.records[0].phone=found(list[0].records[0],'202-555-0100');
 a.records[0].email=found(list[0].records[0],'info@fixture-only.example.com');
 b.records[0].email=found(list[1].records[0],'contact@fixture-only.example.com');
 return {bundle,pins:pinsFor(bundle)};
}
function pinsFor(bundle){
 return {inventory_sha256:F.pin.inventory_sha256,batches:list.map(b=>({
   batch:b.batch,records:b.count,queue_sha256:b.queue_sha256,evidence_sha256:sha(bundle.get(b.batch)),
   proposal_sha256:previewEvidence(F.a,b,bundle.get(b.batch),F.rows,F.pin,day).proposal_sha256,prior_render_preview_observed:b!==list[1]
 }))};
}
const report=d=>reconcile(F.a,F.rows,d.bundle,d.pins,F.pin,day);
test('production pins contain 17 exact queues, 116 records and 14 observed previews',()=>{
 const p=loadPins();assert.equal(p.batches.length,17);assert.equal(p.batches.reduce((n,b)=>n+b.records,0),116);
 assert.equal(p.batches.filter(b=>b.prior_render_preview_observed).length,14);
 assert.deepEqual(p.batches.filter(b=>!b.prior_render_preview_observed).map(b=>b.batch),['businesses-01','businesses-03','businesses-04']);
});
test('all batches reconcile and project coverage without writes or disclosure of proposed values',()=>{
 const d=data(),r=report(d);assert.equal(r.batches_revalidated,17);assert.equal(r.priority_records_reviewed,116);
 assert.equal(r.priority_fields_reviewed,232);assert.equal(r.fields_proposed,3);assert.equal(r.vendors_proposed,2);
 assert.equal(r.projected_coverage_if_later_approved.phone,802);assert.equal(r.projected_coverage_if_later_approved.email,578);
 assert.equal(r.projected_coverage_if_later_approved.both,494);assert.equal(r.projected_coverage_if_later_approved.neither,114);
 assert.equal(r.authorized_to_write,false);assert.equal(r.fields_written,0);assert.equal(r.contact_delivery_verified,false);
 assert.ok(!JSON.stringify(r).includes('fixture-only.example.com'));assert.equal(report(d).reconciliation_sha256,r.reconciliation_sha256);
});
test('rejects changed evidence or changed expected proposal hash',()=>{
 const d=data();d.bundle.get(list[0].batch).records[0].phone.published_text+=' altered';assert.throws(()=>report(d),/Evidence fingerprint mismatch/);
 const e=data();e.pins.batches[0].proposal_sha256='0'.repeat(64);assert.throws(()=>report(e),/Proposal fingerprint mismatch/);
});
test('rejects incomplete, missing or reordered pinned batches',()=>{
 const d=data();d.bundle.delete(list[0].batch);assert.throws(()=>report(d),/Batch count/);
 const e=data();e.pins.batches.reverse();assert.throws(()=>report(e),/ordering differs/);
});
test('pending research blocks reconciliation even when individually valid',()=>{
 const d=data();d.bundle.get(list[0].batch).records[1].phone.status='pending';d.pins=pinsFor(d.bundle);assert.throws(()=>report(d),/Pending research/);
});
test('normalized cross-batch collision fails even though each batch alone passes',()=>{
 const d=data();d.bundle.get(list[1].batch).records[0].phone=found(list[1].records[0],'+1 (202) 555-0100');
 d.pins=pinsFor(d.bundle);assert.throws(()=>report(d),/Contact collision/);
});
test('cross-batch email collision is case-insensitive',()=>{
 const d=data();d.bundle.get(list[1].batch).records[0].email=found(list[1].records[0],'INFO@fixture-only.example.com');
 d.pins=pinsFor(d.bundle);assert.throws(()=>report(d),/Contact collision/);
});
test('actual production snapshot gate rejects synthetic inventory',()=>{
 const d=data();assert.throws(()=>reconcile(F.a,F.rows,d.bundle,d.pins),/fingerprint differs/);
});
test('evidence dir exact set, hash, and symlink checks',()=>{
 const d=data(),dir=fs.mkdtempSync(join(tmpdir(),'5c2-fixture-'));
 try{
  for(const [name,e] of d.bundle)fs.writeFileSync(join(dir,'phase5c1-'+name+'-evidence.json'),JSON.stringify(e));
  assert.equal(loadEvidence(dir,d.pins).size,17);
  const extra=join(dir,'extra.json');fs.writeFileSync(extra,'{}');assert.throws(()=>loadEvidence(dir,d.pins),/file set differs/);fs.unlinkSync(extra);
  const file=join(dir,'phase5c1-'+list[0].batch+'-evidence.json');fs.writeFileSync(file,'{}');assert.throws(()=>loadEvidence(dir,d.pins),/fingerprint mismatch/);
  fs.unlinkSync(file);assert.throws(()=>loadEvidence(dir,d.pins),/file set differs/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('unknown or write flags are rejected',()=>{
 for(const args of [[],['--apply'],['--force'],['--evidence-dir='],['--evidence-dir=x','--apply']])assert.throws(()=>options(args));
 assert.equal(options(['--evidence-dir=/tmp/review']).directory,'/tmp/review');
});
test('single read-only transaction uses existing SQL whitelist and rolls back',async()=>{
 const d=data(),c=mock();const r=await run(c,deps,d.bundle,d.pins,F.pin,day);
 assert.equal(r.fields_proposed,3);assert.deepEqual(c.calls,[SQL.begin,SQL.statement,SQL.lock,SQL.idle,SQL.timezone,SQL.schema,SQL.inventory,SQL.rollback]);
});
test('schema drift, fingerprint mismatch and evidence failure roll back',async()=>{
 const d=data();for(const c of [mock(F.rows,cols.slice(1)),mock(F.rows,[...cols,'firm_id']),mock(F.rows.slice(1))]){
  await assert.rejects(run(c,deps,d.bundle,d.pins,F.pin,day));assert.equal(c.calls.at(-1),SQL.rollback);
 }
 const c=mock();await assert.rejects(run(c,deps,d.bundle,d.pins,PRODUCTION,day));assert.equal(c.calls.at(-1),SQL.rollback);
 const e=mock();d.bundle.get(list[0].batch).records.pop();await assert.rejects(run(e,deps,d.bundle,d.pins,F.pin,day));assert.equal(e.calls.at(-1),SQL.rollback);
});
