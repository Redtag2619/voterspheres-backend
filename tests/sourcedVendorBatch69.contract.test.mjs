import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateInputs,planBatch69,runBatch69,SQL} from '../services/sourcedVendorBatch69.js';
const json=p=>JSON.parse(readFileSync(new URL(p,import.meta.url),'utf8'));
const base=json('../data/sourcedVendorImport.json'),prior=json('../data/sourcedVendorImportBatch68.json'),batch=json('../data/sourcedVendorImportBatch69.json');
const fixture=[...base.profiles,...prior.profiles].map((p,i)=>({...p,id:i+3,source:base.source,vendor_name:p.name,
 category:p.category||'Political services',notes_text:'{}',status:'research',contract_value:null,updated:'old',version:'1',row_json:'old'+i}));
const cols=['id','external_id','source','vendor_name','name','website','email','phone','status','category','contract_value','notes','source_updated_at','last_imported_at','created_at','updated_at'];
function mock(){
 const db={rows:structuredClone(fixture),calls:[],cols:[...cols],writes:0,connected:0,async connect(){
  db.connected++;
  return {release(){},async query(q,a){
   db.calls.push(q);assert.ok(Object.values(SQL).includes(q),'Unexpected SQL');
   if(q===SQL.beginRead||q===SQL.beginWrite){db.temp=structuredClone(db.rows);return {};}
   if(q===SQL.schema)return {rows:db.cols.map(column_name=>({column_name}))};
   if(q===SQL.inventory)return {rows:structuredClone(db.temp)};
   if(q===SQL.rollback){db.temp=null;return {};}
   if(q===SQL.commit){db.rows=db.temp;db.temp=null;return {command:'COMMIT'};}
   if(q===SQL.insert){
    db.writes++;if(db.fail===db.writes)throw Error('Injected insert failure');
    const [external_id,name,website,email,phone,notes_text]=a;
    const id=1000+db.writes;
    db.temp.push({id,external_id,name,vendor_name:name,source:base.source,website,email,phone,notes_text,category:'Political services',status:'research',contract_value:null,updated:'new',version:'2',row_json:'new'+id});
    if(db.corruptExisting)db.temp[0].name='changed';
    if(db.corruptNew)db.temp.at(-1).email='wrong@other.org';
    return {rowCount:1,rows:[{id}]};
   }
   return {};
  }};
 }};
 return db;
}
test('reviewed manifests validate and retain 773 historical and eight Batch 68 profiles',()=>{
 validateInputs(base,prior,batch);assert.equal(base.profiles.length,773);assert.equal(prior.profiles.length,8);assert.equal(batch.profiles.length,8);
 assert.equal(batch.profiles.filter(p=>p.phone).length,8);assert.equal(batch.profiles.filter(p=>p.email).length,4);
 assert.ok(batch.profiles.every(p=>p.checked_on==='2026-12-22'&&p.fec_identity_status==='not_linked'));
});
test('preview eight additions; repeat preserves all 789 and prior vendor contacts',async()=>{
 const db=mock(),old=structuredClone(db.rows),p=await runBatch69(db,base,prior,batch);
 assert.deepEqual([p.inserts,p.preserved,p.conflicts,p.records_inserted],[8,781,0,0]);
 assert.equal(db.calls[0],SQL.beginRead);assert.equal(db.calls.at(-1),SQL.rollback);assert.equal(db.writes,0);
 assert.equal((await runBatch69(db,base,prior,batch)).plan_sha256,p.plan_sha256);
 const result=await runBatch69(db,base,prior,batch,{apply:true,expectedPlan:p.plan_sha256});
 assert.equal(result.records_inserted,8);assert.equal(result.verified_preserved_after,789);
 assert.deepEqual(db.rows.slice(0,781),old);assert.equal(db.rows.length,789);
 assert.ok(db.calls.includes(SQL.beginWrite));assert.ok(db.calls.includes(SQL.lock));
 const repeat=await runBatch69(db,base,prior,batch);
 assert.deepEqual([repeat.inserts,repeat.preserved,repeat.conflicts,repeat.records_inserted],[0,789,0,0]);
 await assert.rejects(runBatch69(db,base,prior,batch,{apply:true,expectedPlan:repeat.plan_sha256}),/No pending/);
 assert.equal(db.writes,8);
});
test('existing Phase 4 emails are never overwritten',async()=>{
 const db=mock();db.rows[0].email='existing@example.org';const old=structuredClone(db.rows);
 const p=await runBatch69(db,base,prior,batch);await runBatch69(db,base,prior,batch,{apply:true,expectedPlan:p.plan_sha256});
 assert.deepEqual(db.rows.slice(0,781),old);
});
test('out-of-manifest vendor rows are not touched',async()=>{
 const db=mock(),extra={...db.rows[0],id:990,external_id:'manual:990',website:'https://unrelated.org',name:'Unrelated',vendor_name:'Unrelated',email:null,phone:null,source:'manual'};
 db.rows.push(extra);const old=structuredClone(db.rows);const p=await runBatch69(db,base,prior,batch);
 await runBatch69(db,base,prior,batch,{apply:true,expectedPlan:p.plan_sha256});
 assert.deepEqual(db.rows.slice(0,782),old);
});
for(const [label,mutate] of [
 ['name',r=>r.name=batch.profiles[0].name],
 ['domain',r=>r.website=batch.profiles[0].website],
 ['alias',r=>r.vendor_name='Penmor'],
 ['email',r=>r.email=batch.profiles[0].email],
 ['phone',r=>r.phone=batch.profiles[1].phone],
 ['external ID',r=>r.external_id=batch.profiles[0].external_id]
]){
 test('collision blocks whole batch: '+label,async()=>{
  const db=mock(),r={...db.rows[0],id:992,external_id:'other-992',source:'manual',name:'Other',vendor_name:'Other',website:'https://other.org',phone:null,email:null};
  mutate(r);db.rows.push(r);const p=await runBatch69(db,base,prior,batch);
  assert.ok(p.conflicts>0);await assert.rejects(runBatch69(db,base,prior,batch,{apply:true,expectedPlan:p.plan_sha256}),/conflicts/);
  assert.equal(db.writes,0);assert.equal(db.calls.at(-1),SQL.rollback);
 });
}
for(const [label,mutate] of [
 ['tenant scope',db=>db.cols.push('tenant_id')],['firm scope',db=>db.cols.push('firm_id')],['workspace scope',db=>db.cols.push('workspace_id')],
 ['missing schema',db=>db.cols.pop()],['missing Batch 68 vendor',db=>db.rows.pop()],['missing Batch 67 vendor',db=>db.rows.shift()],['renamed baseline',db=>db.rows[0].name='Wrong'],
 ['duplicate ID',db=>db.rows[1].id=db.rows[0].id],['row cap',db=>db.rows=Array(10001).fill(db.rows[0])]
]){
 test('fails closed: '+label,async()=>{const db=mock();mutate(db);await assert.rejects(runBatch69(db,base,prior,batch));assert.equal(db.writes,0);assert.equal(db.calls.at(-1),SQL.rollback);});
}
test('approval hash required before connecting',async()=>{const db=mock();await assert.rejects(runBatch69(db,base,prior,batch,{apply:true}));assert.equal(db.connected,0);});
test('stale approval blocked',async()=>{const db=mock(),p=await runBatch69(db,base,prior,batch);db.rows[0].version='99';await assert.rejects(runBatch69(db,base,prior,batch,{apply:true,expectedPlan:p.plan_sha256}),/changed/);assert.equal(db.writes,0);});
for(const prop of ['fail','corruptExisting','corruptNew']){
 test('transaction rolls back on '+prop,async()=>{const db=mock(),old=structuredClone(db.rows),p=await runBatch69(db,base,prior,batch);db[prop]=prop==='fail'?3:true;await assert.rejects(runBatch69(db,base,prior,batch,{apply:true,expectedPlan:p.plan_sha256}));assert.equal(db.calls.at(-1),SQL.rollback);assert.deepEqual(db.rows,old);});
}
test('tampered supplemental contact or date is rejected',()=>{
 for(const [key,value] of [['email','guess@other.org'],['checked_on','2026-12-21']]){
  const m=structuredClone(batch);m.profiles[0][key]=value;assert.throws(()=>validateInputs(base,prior,m),/reviewed manifest changed/);
 }
 const m=structuredClone(base);m.profiles[0].name='Altered';assert.throws(()=>validateInputs(m,prior,batch),/baseline changed/);
});

test('Batch 68 manifest cannot drift',()=>{
 const edited=structuredClone(prior);edited.profiles[0].name='Wrong';
 assert.throws(()=>validateInputs(base,edited,batch),/Batch 68 supplemental manifest changed/);
});
test('existing Batch 68 contact improvements stay intact',async()=>{
 const db=mock();db.rows[773].phone='202-555-0100';db.rows[773].email='updated@example.org';
 const old=structuredClone(db.rows);const p=await runBatch69(db,base,prior,batch);
 await runBatch69(db,base,prior,batch,{apply:true,expectedPlan:p.plan_sha256});
 assert.deepEqual(db.rows.slice(0,781),old);
});

test('R1 preserves Finishing & Mailing Center after the discovered FMC phone collision',async()=>{
 const db=mock(),existing=db.rows.find(r=>r.external_id==='directory:web:mailingcenter.net');
 assert.ok(existing);existing.phone='214-747-6244';
 const before=structuredClone(db.rows);
 assert.equal(batch.profiles.some(p=>p.external_id==='directory:web:fmcprinting.com'),false);
 const plan=await runBatch69(db,base,prior,batch);
 assert.deepEqual([plan.inserts,plan.preserved,plan.conflicts],[8,781,0]);
 assert.ok(plan.actions.some(a=>a.external_id==='directory:web:ssicards.com'&&a.action==='insert'));
 await runBatch69(db,base,prior,batch,{apply:true,expectedPlan:plan.plan_sha256});
 assert.deepEqual(db.rows.slice(0,781),before);
 assert.equal(db.rows.filter(r=>r.phone==='214-747-6244').length,1);
});
test('R1 rejects the previous production preview digest without writing',async()=>{
 const db=mock();
 await assert.rejects(runBatch69(db,base,prior,batch,{apply:true,expectedPlan:'2c1d57c2f5b6f1218784c43419a0515f5db55adb7380c8b2b5a13f61d26b657b'}),/changed/);
 assert.equal(db.writes,0);
});
test('R1 detects a pre-existing SSI Cards phone or alias in production',async()=>{
 for(const fields of [{phone:'1 (800) 800-7741'},{vendor_name:'SSI Cards Inc'}]){
  const db=mock();db.rows.push({...db.rows[0],id:992,source:'manual',external_id:'manual:ssi',name:'Other',vendor_name:'Other',website:'https://other.org',email:null,phone:null,...fields});
  const plan=await runBatch69(db,base,prior,batch);
  assert.equal(plan.conflicts,1);
  assert.ok(plan.actions.some(a=>a.external_id==='directory:web:ssicards.com'&&a.action==='conflict'));
  await assert.rejects(runBatch69(db,base,prior,batch,{apply:true,expectedPlan:plan.plan_sha256}),/conflicts/);
  assert.equal(db.writes,0);
 }
});
