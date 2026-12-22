import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateInputs,planBatch75,runBatch75,SQL} from '../services/sourcedVendorBatch75.js';
const json=p=>JSON.parse(readFileSync(new URL(p,import.meta.url),'utf8'));
const base=json('../data/sourcedVendorImport.json'),prior=json('../data/sourcedVendorImportBatch68.json'),batch69=json('../data/sourcedVendorImportBatch69.json'),batch70=json('../data/sourcedVendorImportBatch70.json'),batch71=json('../data/sourcedVendorImportBatch71.json'),batch72=json('../data/sourcedVendorImportBatch72.json'),batch73=json('../data/sourcedVendorImportBatch73.json'),batch74=json('../data/sourcedVendorImportBatch74.json'),batch=json('../data/sourcedVendorImportBatch75.json');
const fixture=[...base.profiles,...prior.profiles,...batch69.profiles,...batch70.profiles,...batch71.profiles,...batch72.profiles,...batch73.profiles,...batch74.profiles].map((p,i)=>({...p,id:i+3,source:base.source,vendor_name:p.name,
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
test('reviewed manifests validate and retain all 829 historical profiles',()=>{
 validateInputs(base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch);assert.equal(base.profiles.length,773);assert.equal(prior.profiles.length,8);assert.equal(batch69.profiles.length,8);assert.equal(batch70.profiles.length,8);assert.equal(batch71.profiles.length,8);assert.equal(batch72.profiles.length,8);assert.equal(batch73.profiles.length,8);assert.equal(batch74.profiles.length,8);assert.equal(batch.profiles.length,8);
 assert.equal(batch.profiles.filter(p=>p.phone).length,8);assert.equal(batch.profiles.filter(p=>p.email).length,6);
 assert.ok(batch.profiles.every(p=>p.checked_on==='2026-12-22'&&p.fec_identity_status==='not_linked'));
});
test('preview eight additions; repeat preserves all 837 and prior vendor contacts',async()=>{
 const db=mock(),old=structuredClone(db.rows),p=await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch);
 assert.deepEqual([p.inserts,p.preserved,p.conflicts,p.records_inserted],[8,829,0,0]);
 assert.equal(db.calls[0],SQL.beginRead);assert.equal(db.calls.at(-1),SQL.rollback);assert.equal(db.writes,0);
 assert.equal((await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch)).plan_sha256,p.plan_sha256);
 const result=await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch,{apply:true,expectedPlan:p.plan_sha256});
 assert.equal(result.records_inserted,8);assert.equal(result.verified_preserved_after,837);
 assert.deepEqual(db.rows.slice(0,829),old);assert.equal(db.rows.length,837);
 assert.ok(db.calls.includes(SQL.beginWrite));assert.ok(db.calls.includes(SQL.lock));
 const repeat=await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch);
 assert.deepEqual([repeat.inserts,repeat.preserved,repeat.conflicts,repeat.records_inserted],[0,837,0,0]);
 await assert.rejects(runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch,{apply:true,expectedPlan:repeat.plan_sha256}),/No pending/);
 assert.equal(db.writes,8);
});
test('existing Phase 4 emails are never overwritten',async()=>{
 const db=mock();db.rows[0].email='existing@example.org';const old=structuredClone(db.rows);
 const p=await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch);await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch,{apply:true,expectedPlan:p.plan_sha256});
 assert.deepEqual(db.rows.slice(0,829),old);
});
test('out-of-manifest vendor rows are not touched',async()=>{
 const db=mock(),extra={...db.rows[0],id:990,external_id:'manual:990',website:'https://unrelated.org',name:'Unrelated',vendor_name:'Unrelated',email:null,phone:null,source:'manual'};
 db.rows.push(extra);const old=structuredClone(db.rows);const p=await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch);
 await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch,{apply:true,expectedPlan:p.plan_sha256});
 assert.deepEqual(db.rows.slice(0,830),old);
});
for(const [label,mutate] of [
 ['name',r=>r.name=batch.profiles[0].name],
 ['domain',r=>r.website=batch.profiles[0].website],
 ['alias',r=>r.vendor_name='Advertisers Printing'],
 ['email',r=>r.email=batch.profiles[1].email],
 ['phone',r=>r.phone=batch.profiles[1].phone],
 ['external ID',r=>r.external_id=batch.profiles[0].external_id]
]){
 test('collision blocks whole batch: '+label,async()=>{
  const db=mock(),r={...db.rows[0],id:992,external_id:'other-992',source:'manual',name:'Other',vendor_name:'Other',website:'https://other.org',phone:null,email:null};
  mutate(r);db.rows.push(r);const p=await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch);
  assert.ok(p.conflicts>0);await assert.rejects(runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch,{apply:true,expectedPlan:p.plan_sha256}),/conflicts/);
  assert.equal(db.writes,0);assert.equal(db.calls.at(-1),SQL.rollback);
 });
}
for(const [label,mutate] of [
 ['tenant scope',db=>db.cols.push('tenant_id')],['firm scope',db=>db.cols.push('firm_id')],['workspace scope',db=>db.cols.push('workspace_id')],
 ['missing schema',db=>db.cols.pop()],['missing Batch 74 vendor',db=>db.rows.pop()],['missing Batch 73 vendor',db=>db.rows.splice(813,1)],['missing Batch 72 vendor',db=>db.rows.splice(805,1)],['missing Batch 71 vendor',db=>db.rows.splice(797,1)],['missing Batch 70 vendor',db=>db.rows.splice(789,1)],['missing Batch 69 vendor',db=>db.rows.splice(781,1)],['missing Batch 68 vendor',db=>db.rows.splice(773,1)],['missing Batch 67 vendor',db=>db.rows.shift()],['renamed baseline',db=>db.rows[0].name='Wrong'],
 ['duplicate ID',db=>db.rows[1].id=db.rows[0].id],['row cap',db=>db.rows=Array(10001).fill(db.rows[0])]
]){
 test('fails closed: '+label,async()=>{const db=mock();mutate(db);await assert.rejects(runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch));assert.equal(db.writes,0);assert.equal(db.calls.at(-1),SQL.rollback);});
}
test('approval hash required before connecting',async()=>{const db=mock();await assert.rejects(runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch,{apply:true}));assert.equal(db.connected,0);});
test('stale approval blocked',async()=>{const db=mock(),p=await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch);db.rows[0].version='99';await assert.rejects(runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch,{apply:true,expectedPlan:p.plan_sha256}),/changed/);assert.equal(db.writes,0);});
for(const prop of ['fail','corruptExisting','corruptNew']){
 test('transaction rolls back on '+prop,async()=>{const db=mock(),old=structuredClone(db.rows),p=await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch);db[prop]=prop==='fail'?3:true;await assert.rejects(runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch,{apply:true,expectedPlan:p.plan_sha256}));assert.equal(db.calls.at(-1),SQL.rollback);assert.deepEqual(db.rows,old);});
}
test('tampered supplemental contact or date is rejected',()=>{
 for(const [key,value] of [['email','guess@other.org'],['checked_on','2026-12-21']]){
  const m=structuredClone(batch);m.profiles[0][key]=value;assert.throws(()=>validateInputs(base,prior,batch69,batch70,batch71,batch72,batch73,batch74,m),/reviewed manifest changed/);
 }
 const m=structuredClone(base);m.profiles[0].name='Altered';assert.throws(()=>validateInputs(m,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch),/baseline changed/);
});

test('Batch 68 manifest cannot drift',()=>{
 const edited=structuredClone(prior);edited.profiles[0].name='Wrong';
 assert.throws(()=>validateInputs(base,edited,batch69,batch70,batch71,batch72,batch73,batch74,batch),/Batch 68 supplemental manifest changed/);
});
test('existing Batch 68 contact improvements stay intact',async()=>{
 const db=mock();db.rows[773].phone='202-555-0100';db.rows[773].email='updated@example.org';
 const old=structuredClone(db.rows);const p=await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch);
 await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch,{apply:true,expectedPlan:p.plan_sha256});
 assert.deepEqual(db.rows.slice(0,829),old);
});


test('Batch 69 R1 manifest cannot drift',()=>{
 const edited=structuredClone(batch69);edited.profiles[0].name='Wrong';
 assert.throws(()=>validateInputs(base,prior,edited,batch70,batch71,batch72,batch73,batch74,batch),/Batch 69 R1 supplemental manifest changed/);
});
test('production-like prior contact changes and the FMC rebrand remain untouched',async()=>{
 const db=mock();const previous=db.rows.find(r=>r.external_id==='directory:web:mailingcenter.net');
 previous.phone='214-747-6244';db.rows[781].email='enriched@example.org';
 const before=structuredClone(db.rows);
 const p=await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch);
 assert.equal(p.inserts,8);
 await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch,{apply:true,expectedPlan:p.plan_sha256});
 assert.deepEqual(db.rows.slice(0,829),before);
 assert.equal(db.rows.filter(r=>r.phone==='214-747-6244').length,1);
});

test('Batch 70 manifest cannot drift',()=>{
 const edited=structuredClone(batch70);edited.profiles[0].name='Wrong';
 assert.throws(()=>validateInputs(base,prior,batch69,edited,batch71,batch72,batch73,batch74,batch),/Batch 70 supplemental manifest changed/);
});
test('existing Batch 70 contact improvements stay intact',async()=>{
 const db=mock();db.rows[789].email='updated@example.org';const before=structuredClone(db.rows);
 const p=await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch);
 await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch,{apply:true,expectedPlan:p.plan_sha256});
 assert.deepEqual(db.rows.slice(0,829),before);
});

test('Batch 71 manifest cannot drift',()=>{
 const edited=structuredClone(batch71);edited.profiles[0].phone='202-555-0100';
 assert.throws(()=>validateInputs(base,prior,batch69,batch70,edited,batch72,batch73,batch74,batch),/Batch 71 supplemental manifest changed/);
});
test('existing Batch 71 contact improvements stay intact',async()=>{
 const db=mock();db.rows[797].email='updated@example.org';const before=structuredClone(db.rows);
 const p=await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch);
 await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch,{apply:true,expectedPlan:p.plan_sha256});
 assert.deepEqual(db.rows.slice(0,829),before);
});

test('Batch 72 manifest cannot drift',()=>{
 const edited=structuredClone(batch72);edited.profiles[0].phone='202-555-0100';
 assert.throws(()=>validateInputs(base,prior,batch69,batch70,batch71,edited,batch73,batch74,batch),/Batch 72 supplemental manifest changed/);
});
test('existing Batch 72 contact improvements stay intact',async()=>{
 const db=mock();db.rows[805].email='updated@example.org';const before=structuredClone(db.rows);
 const p=await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch);
 await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch,{apply:true,expectedPlan:p.plan_sha256});
 assert.deepEqual(db.rows.slice(0,829),before);
});

test('Batch 73 manifest cannot drift',()=>{
 const edited=structuredClone(batch73);edited.profiles[0].phone='202-555-0100';
 assert.throws(()=>validateInputs(base,prior,batch69,batch70,batch71,batch72,edited,batch74,batch),/Batch 73 supplemental manifest changed/);
});
test('existing Batch 73 contact improvements stay intact',async()=>{
 const db=mock();db.rows[813].email='updated@example.org';const before=structuredClone(db.rows);
 const p=await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch);
 await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch,{apply:true,expectedPlan:p.plan_sha256});
 assert.deepEqual(db.rows.slice(0,829),before);
});

test('Batch 74 manifest cannot drift',()=>{
 const edited=structuredClone(batch74);edited.profiles[0].phone='202-555-0100';
 assert.throws(()=>validateInputs(base,prior,batch69,batch70,batch71,batch72,batch73,edited,batch),/Batch 74 supplemental manifest changed/);
});
test('existing Batch 74 contact improvements stay intact',async()=>{
 const db=mock();db.rows[821].email='updated@example.org';const before=structuredClone(db.rows);
 const p=await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch);
 await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch,{apply:true,expectedPlan:p.plan_sha256});
 assert.deepEqual(db.rows.slice(0,829),before);
});
for(const [label,fields,target] of [
 ['Advertisers alternate corporate email domain',{website:'https://advprinting.com/'},'advertisersprinting.com'],
 ['Strategic Factory legal name',{vendor_name:'KM Printing LLC'},'strategicfactory.com'],
 ['Strategic Factory legacy Ink About It',{name:'Ink About It'},'strategicfactory.com'],
 ['Strategic Factory acquired signage brand',{name:'A|A Signs'},'strategicfactory.com'],
 ['Print Farm alternate domain',{external_id:'directory:web:printfarm.com'},'pf-solutions.com'],
 ['Print Farm toll free',{phone:'866-400-0098'},'pf-solutions.com'],
 ['Uptown alternate number',{phone:'410-905-2543'},'uptownpress.com'],
 ['Direct One legal entity',{name:'Crossroads Mail Hold Co LLC'},'directoneinc.com'],
 ['Direct One DASH project',{website:'https://dashcreative.io/'},'directoneinc.com'],
 ['Direct One alternate chamber number',{phone:'407-657-6698'},'directoneinc.com'],
 ['Harcourt associated name',{name:'Harcourt Outlines Inc'},'harcourtpolitical.com'],
 ['Harcourt associated domain',{website:'https://harcourtindustries.com/'},'harcourtpolitical.com']
]){
 test('related identity must be reviewed: '+label,async()=>{
  const db=mock();
  db.rows.push({...db.rows[0],id:992,source:'manual',external_id:'manual:992',name:'Other',vendor_name:'Other',website:'https://other.org',email:null,phone:null,...fields});
  const p=await runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch);
  assert.equal(p.conflicts,1);
  assert.ok(p.actions.some(a=>a.external_id==='directory:web:'+target&&a.action==='conflict'));
  await assert.rejects(runBatch75(db,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch,{apply:true,expectedPlan:p.plan_sha256}),/conflicts/);
  assert.equal(db.writes,0);
 });
}
