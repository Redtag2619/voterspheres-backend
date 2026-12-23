import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {buildAudit,repositoryDependencies,options as auditOptions,SQL as READ} from '../scripts/contact-enrichment/coverage5b.mjs';
import {PRODUCTION,batches,templateFor,previewEvidence} from '../scripts/contact-enrichment/priority5c1.mjs';
import {reconcile} from '../scripts/contact-enrichment/reconciliation5c2.mjs';
import {template,evaluate} from '../scripts/contact-enrichment/review5c3.mjs';
import {validateApproval,buildPlan} from '../scripts/contact-enrichment/preview5c4.mjs';
import {PLAN_SHA256,ROWS_SHA256,options,materialize,run,SQL} from '../scripts/contact-enrichment/apply5c5.mjs';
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
 a.records[1].phone=found(list[0].records[1],'+1 (202) 555-0101');
 a.records[2].email=found(list[0].records[2],'HELLO@fixture-only.example.com');
 a.records[3].email=found(list[0].records[3],'sales@fixture-only.example.com');
 return {bundle,pins:pinsFor(bundle)};
}
function pinsFor(bundle){
 return {inventory_sha256:F.pin.inventory_sha256,batches:list.map(b=>({
   batch:b.batch,records:b.count,queue_sha256:b.queue_sha256,evidence_sha256:sha(bundle.get(b.batch)),
   proposal_sha256:previewEvidence(F.a,b,bundle.get(b.batch),F.rows,F.pin,day).proposal_sha256,prior_render_preview_observed:b!==list[1]
 }))};
}
const report=d=>reconcile(F.a,F.rows,d.bundle,d.pins,F.pin,day);

// Synthetic fixture approvals require no real reviewer, source or authorization.
function setup(){
 const d=data(),entries=[];
 for(const b of list){
  for(const p of previewEvidence(F.a,b,d.bundle.get(b.batch),F.rows,F.pin,day).proposals)for(const c of p.changes){
   const e=d.bundle.get(b.batch).records.find(x=>x.external_id===p.external_id);
   entries.push({candidate_sha256:sha([b.batch,p.external_id,c.field]),id:p.id,external_id:p.external_id,name:p.name,category:p.category,batch:b.batch,
    field:c.field,value:e[c.field].value,source_url:c.source_url,checked_on:c.checked_on,published_text:c.published_text,organization_contact:true,
    source_url_pattern:'other',review_cues:['manual_context_check_required']});
  }
 }
 const w=template(entries);w.reviewer='synthetic-fixture';
 for(const e of w.entries)e.decision={status:'approved',purpose:'general_organization',reviewed_on:day,source_reviewed:true,entity_confirmed:true,exact_value_confirmed:true,organization_contact_confirmed:true,reason:'Synthetic test only.'};
 w.entries[4].decision={status:'rejected',purpose:'unknown',reviewed_on:day,source_reviewed:false,entity_confirmed:false,exact_value_confirmed:false,organization_contact_confirmed:false,reason:'Synthetic rejected finding.'};
 w.entries[5].decision={status:'deferred',purpose:'unknown',reviewed_on:day,source_reviewed:false,entity_confirmed:false,exact_value_confirmed:false,organization_contact_confirmed:false,reason:'Synthetic deferred finding.'};
 const manifest=evaluate(entries,w,day).manifest,approval=validateApproval(entries,manifest,manifest.approval_manifest_sha256,day);
 return {...d,entries,w,manifest,approval,reconciliation:report(d).reconciliation_sha256};
}

const D=setup();
const preview=buildPlan(F.a,F.rows,D.entries,D.approval,D.bundle,D.pins,F.pin,D.reconciliation,day);
const cfg={expectedPlan:preview.plan_sha256,expectedRows:preview.all_scanned_rows_sha256,pin:F.pin,expectedReconciliation:D.reconciliation,now:day};
const previewOpts={apply:false,expected:null,confirmed:false};
const applyOpts={apply:true,expected:cfg.expectedPlan,confirmed:true};
const invoke=(c,o=previewOpts,config=cfg,d=D)=>run(c,deps,d.entries,d.approval,d.bundle,d.pins,o,config);
const updates=[SQL.phone,SQL.email,SQL.both];
const stamp={xid:'999999',at:new Date(day+'T12:00:00Z')};

// Transaction-aware fixture. Not a real PostgreSQL server. The mock rejects
// every SQL string outside the explicit whitelist and checks all bind guards.
function mock({mutateAfter,failUpdate=0,commitFailure=false,commitRollback=false,unsafe=false,columns=cols,initial=F.rows,rollbackFailure=false}={}){
 let rows=structuredClone(initial),base=structuredClone(initial),count=0,committed=false;
 const preserved=()=>rows.map(r=>({id:r.id,preserved:JSON.stringify({id:r.id,external_id:r.external_id,category:r.category,source:r.source,name:r.name,website:r.website,contract_value:r.contract_value??null})}));
 return {calls:[],get rows(){return rows;},get committed(){return committed;},get count(){return count;},async query(q,params){
  this.calls.push(q);assert.ok(Object.values(SQL).includes(q)||Object.values(READ).includes(q),'Unexpected SQL');
  if(q===READ.schema)return {rows:columns.map(column_name=>({column_name}))};
  if(q===SQL.schemaSafety)return {rows:[{safe:!unsafe}]};
  if(q===READ.inventory)return {rows:structuredClone(rows)};
  if(q===SQL.preserved)return {rows:preserved()};
  if(q===SQL.stamp)return {rows:[stamp]};
  if(updates.includes(q)){
   count++;
   if(failUpdate===count)return {rowCount:0,rows:[]};
   const r=rows.find(r=>r.id===params[0]);
   assert.equal(params[1],r.external_id);assert.equal(params[2],r.version);assert.equal(params[3],r.updated);assert.equal(params[4],r.notes_text);
   assert.equal(r.phone,null);assert.equal(r.email,null);
   let i=5;if(q===SQL.phone||q===SQL.both)r.phone=params[i++];if(q===SQL.email||q===SQL.both)r.email=params[i++];
   r.notes_text=params[i];r.version=stamp.xid;r.updated='fixture-committed';
   const result={rowCount:1,rows:[{id:r.id,version:r.version,updated:r.updated}]};
   if(count===preview.vendors_planned&&mutateAfter)mutateAfter(rows,r);
   return result;
  }
  if(q===SQL.commit){
   if(commitFailure){committed=true;throw Object.assign(new Error('Connection lost'),{code:'ECONNRESET'});}
   if(commitRollback){rows=structuredClone(base);return {command:'ROLLBACK'};}
   committed=true;return {command:'COMMIT'};
  }
  if(q===READ.rollback){if(rollbackFailure)throw Error('connection gone');if(!committed)rows=structuredClone(base);return {command:'ROLLBACK'};}
  return {};
 }};
}

import {auditCommitted,run as auditRun,options as options6,PRODUCTION_POST} from '../scripts/contact-enrichment/audit5c6.mjs';
const c=mock(),commit=await invoke(c,applyOpts),post=structuredClone(c.rows);
const expected={
 inventory:commit.after_inventory_sha256,rows:commit.after_all_scanned_rows_sha256,
 plan:commit.plan_sha256,preRows:cfg.expectedRows,approval:D.manifest.approval_manifest_sha256,
 reviewQueue:D.manifest.review_queue_sha256,reviewInventory:D.manifest.inventory_sha256,reviewReconciliation:D.manifest.reconciliation_sha256,
 reconciliation:D.reconciliation,preInventory:F.pin.inventory_sha256,scanned:post.length,priorityRecords:116,batches:17,
 findings:D.entries.length,vendors:D.approval.approved_vendors,approved:D.approval.counts.approved,
 phone:D.approval.approved_phone,email:D.approval.approved_email,both:D.approval.approved_both,
 rejected:1,deferred:1,coverage:D.approval.projected_coverage_if_later_applied
};
const verify=(rows=post,pins=expected)=>auditCommitted(deps,rows,D.entries,D.manifest,D.bundle,D.pins,pins,day);
const live=(client,pins=expected)=>auditRun(client,deps,D.entries,D.manifest,D.bundle,D.pins,pins,day);
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const repin=rows=>({...expected,inventory:audit(rows).inventory_sha256,rows:sha(canonical([...rows].sort((a,b)=>String(a.id)<String(b.id)?-1:String(a.id)>String(b.id)?1:0)))});
const target=rows=>rows.find(r=>r.id===D.entries[0].id);
const alterNotes=(r,fn)=>{const n=JSON.parse(r.notes_text);fn(n);r.notes_text=JSON.stringify(n);};

test('requires private inputs and rejects every write, override or duplicate option',()=>{
 assert.deepEqual(options6(['--evidence-dir=x','--manifest=y']),{directory:'x',manifest:'y'});
 for(const a of [['--apply'],['--live'],['--force'],['--expected-plan='+PLAN_SHA256],['--manifest=z'],['--manifest='],['--write'],['--output=z']])
  assert.throws(()=>options6(['--evidence-dir=x','--manifest=y',...a]));
 assert.throws(()=>options6(['--evidence-dir=x']));
});
test('independently verifies committed fixture and every original missing field',()=>{
 const r=verify();assert.equal(r.status,'committed_snapshot_verified');assert.equal(r.approved_fields_verified,4);assert.equal(r.approved_vendors_verified,3);
 assert.equal(r.priority_records_verified,116);assert.equal(r.priority_fields_verified,232);assert.equal(r.unapproved_priority_fields_still_null,228);
 assert.equal(r.rejected_fields_still_null,1);assert.equal(r.deferred_review_fields_still_null,1);assert.equal(r.history_entries_verified,3);
 assert.equal(r.single_transaction_history_verified,true);assert.equal(r.coverage.neither,113);assert.equal(r.coverage.both,494);
 assert.equal(r.authorized_to_write,false);assert.equal(r.fields_written,0);assert.equal(r.independent_full_column_prepost_audit,false);
 assert.equal(r.independent_fec_or_opportunity_table_audit,false);assert.equal(r.contact_delivery_verified,false);
 assert.equal(r.audit_sha256,verify([...post].reverse()).audit_sha256);
 assert.ok(!JSON.stringify(r).includes('fixture-only.example.com'));assert.ok(!JSON.stringify(r).includes('synthetic-fixture'));
});
test('pre-commit or unpinned snapshot cannot pass',()=>{
 assert.throws(()=>verify(F.rows),/POST_COMMIT_INVENTORY_DRIFT/);
 assert.throws(()=>verify(post,PRODUCTION_POST));
 const rows=structuredClone(post);target(rows).updated='changed';assert.throws(()=>verify(rows),/POST_COMMIT_INVENTORY_DRIFT/);
});
test('excluded row change stops even when directory coverage and inventory are unchanged',()=>{
 const rows=structuredClone(post);rows.at(-1).phone='202-555-0199';
 assert.equal(audit(rows).inventory_sha256,expected.inventory);
 assert.throws(()=>verify(rows),/POST_COMMIT_SCANNED_ROWS_DRIFT/);
});
test('semantic checks reject changed or unapproved contacts and provenance even when synthetic pins are updated',()=>{
 for(const change of [
  rows=>{target(rows).phone='202-555-0199';},
  rows=>alterNotes(target(rows),n=>n.field_sources.phone='https://wrong.example.com/'),
  rows=>{rows.find(r=>r.id===D.entries[4].id)[D.entries[4].field]='replacement@example.com';}
 ]){
  const rows=structuredClone(post);change(rows);assert.throws(()=>verify(rows,repin(rows)));
 }
});
test('history and transaction metadata are validated independently of synthetic snapshot pins',()=>{
 for(const change of [
  n=>{n.contact_enrichment_history=[];},
  n=>{n.contact_enrichment_history.push(n.contact_enrichment_history[0]);},
  n=>{n.contact_enrichment_history[0].fields[0].value_sha256='0'.repeat(64);},
  n=>{n.contact_enrichment_history[0].xid='12';},
  n=>{n.contact_enrichment_history[0].at='2026-12-22T00:00:00.000Z';}
 ]){
  const rows=structuredClone(post);alterNotes(target(rows),change);assert.throws(()=>verify(rows,repin(rows)));
 }
 const rows=structuredClone(post);const n=JSON.parse(target(rows).notes_text);
 alterNotes(rows.find(r=>r.source===deps.config.source&&!JSON.parse(r.notes_text).contact_enrichment_history),x=>x.contact_enrichment_history=n.contact_enrichment_history);
 assert.throws(()=>verify(rows,repin(rows)),/UNEXPECTED_PHASE5C5_HISTORY/);
});
test('excluded record sharing a newly approved contact is rejected by collision gate',()=>{
 const rows=structuredClone(post);rows.at(-1).phone=target(rows).phone;
 assert.throws(()=>verify(rows,repin(rows)),/APPROVED_CONTACT_COLLISION/);
});
test('only read-only SQL is invoked; results are produced after rollback',async()=>{
 const client=mock({initial:post}),r=await live(client);
 assert.equal(r.post_commit_baseline_verified,true);
 assert.deepEqual(client.calls,[READ.begin,READ.statement,READ.lock,READ.idle,READ.timezone,READ.schema,READ.inventory,READ.rollback]);
 assert.equal(client.count,0);assert.equal(client.committed,false);assert.deepEqual(client.rows,post);
});
test('schema drift and read failure fail closed with rollback',async()=>{
 const client=mock({initial:post,columns:[...cols,'workspace_id']});
 await assert.rejects(live(client),/UNEXPECTED_VENDOR_SCHEMA/);assert.equal(client.calls.at(-1),READ.rollback);
 const failed=mock({initial:post});const original=failed.query;
 failed.query=async function(q,...rest){if(q===READ.inventory)throw Error('simulated read failure');return original.call(this,q,...rest);};
 await assert.rejects(live(failed),/simulated read failure/);assert.equal(failed.calls.at(-1),READ.rollback);
});
test('rollback failure cannot produce success',async()=>{
 const client=mock({initial:post,rollbackFailure:true});await assert.rejects(live(client),/READ_ONLY_ROLLBACK_UNCONFIRMED/);
 assert.equal(client.count,0);assert.equal(client.committed,false);
});
