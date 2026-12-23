import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateInputs,planBatch93,runBatch93,SQL} from '../services/sourcedVendorBatch93.js';
const json=p=>JSON.parse(readFileSync(new URL(p,import.meta.url),'utf8'));
const base=json('../data/sourcedVendorImport.json'),prior=json('../data/sourcedVendorImportBatch68.json'),batch69=json('../data/sourcedVendorImportBatch69.json'),batch70=json('../data/sourcedVendorImportBatch70.json'),batch71=json('../data/sourcedVendorImportBatch71.json'),batch72=json('../data/sourcedVendorImportBatch72.json'),batch73=json('../data/sourcedVendorImportBatch73.json'),batch74=json('../data/sourcedVendorImportBatch74.json'),batch75=json('../data/sourcedVendorImportBatch75.json'),batch76=json('../data/sourcedVendorImportBatch76.json'),batch77=json('../data/sourcedVendorImportBatch77.json'),batch78=json('../data/sourcedVendorImportBatch78.json'),batch79=json('../data/sourcedVendorImportBatch79.json'),batch80=json('../data/sourcedVendorImportBatch80.json'),batch81=json('../data/sourcedVendorImportBatch81.json'),batch82=json('../data/sourcedVendorImportBatch82.json'),batch83=json('../data/sourcedVendorImportBatch83.json'),batch84=json('../data/sourcedVendorImportBatch84.json'),batch85=json('../data/sourcedVendorImportBatch85.json'),batch86=json('../data/sourcedVendorImportBatch86.json'),batch87=json('../data/sourcedVendorImportBatch87.json'),batch88=json('../data/sourcedVendorImportBatch88.json'),batch89=json('../data/sourcedVendorImportBatch89.json'),batch90=json('../data/sourcedVendorImportBatch90.json'),batch91=json('../data/sourcedVendorImportBatch91.json'),batch92=json('../data/sourcedVendorImportBatch92.json'),batch=json('../data/sourcedVendorImportBatch93.json');
const fixture=[...base.profiles,...prior.profiles,...batch69.profiles,...batch70.profiles,...batch71.profiles,...batch72.profiles,...batch73.profiles,...batch74.profiles,...batch75.profiles,...batch76.profiles,...batch77.profiles,...batch78.profiles,...batch79.profiles,...batch80.profiles,...batch81.profiles,...batch82.profiles,...batch83.profiles,...batch84.profiles,...batch85.profiles,...batch86.profiles,...batch87.profiles,...batch88.profiles,...batch89.profiles,...batch90.profiles,...batch91.profiles,...batch92.profiles].map((p,i)=>({...p,id:i+3,source:base.source,vendor_name:p.name,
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
const history=[base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch75,batch76,batch77,batch78,batch79,batch80,batch81,batch82,batch83,batch84,batch85,batch86,batch87,batch88,batch89,batch90,batch91,batch92];
const args=[...history,batch];
const run=(db,options)=>runBatch93(db,...args,options);
const manual=(id,fields={})=>({...fixture[0],id,external_id:'manual:'+id,source:'manual',name:'Unrelated '+id,vendor_name:'Unrelated '+id,website:'https://unrelated'+id+'.example.org',email:null,phone:null,...fields});

test('all 973 historical profiles and eight new published contacts validate',()=>{
 validateInputs(...args);
 assert.equal(fixture.length,973);assert.equal(batch.profiles.length,8);
 assert.ok(batch.profiles.every(p=>p.checked_on==='2026-12-23'&&p.fec_identity_status==='not_linked'&&p.phone&&p.email));
 assert.equal(new Set([...fixture,...batch.profiles].map(p=>p.external_id)).size,981);
});
test('production-shaped preview, insertion, repeat, and all prior contact improvements preserved',async()=>{
 const db=mock();
 let offset=0;for(const m of history){db.rows[offset].email='enriched'+offset+'@example.org';offset+=m.profiles.length;}
 db.rows[773].phone='202-555-0100';
 db.rows.find(r=>r.external_id==='directory:web:mailingcenter.net').phone='214-747-6244';
 db.rows.push(manual(1),manual(2));db.rows.sort((a,b)=>a.id-b.id);
 const old=structuredClone(db.rows),p=await run(db);
 assert.equal(p.batch,93);
 assert.deepEqual([p.inserts,p.preserved,p.conflicts,p.records_inserted,p.scanned_vendor_rows],[8,973,0,0,975]);
 assert.equal(db.calls[0],SQL.beginRead);assert.equal(db.calls.at(-1),SQL.rollback);assert.equal(db.writes,0);
 assert.equal((await run(db)).plan_sha256,p.plan_sha256);
 const result=await run(db,{apply:true,expectedPlan:p.plan_sha256});
 assert.equal(result.records_inserted,8);assert.equal(result.verified_preserved_after,981);
 assert.deepEqual(db.rows.slice(0,975),old);assert.equal(db.rows.length,983);
 assert.ok(db.calls.includes(SQL.beginWrite));assert.ok(db.calls.includes(SQL.lock));
 const repeat=await run(db);
 assert.deepEqual([repeat.inserts,repeat.preserved,repeat.conflicts,repeat.records_inserted],[0,981,0,0]);
 await assert.rejects(run(db,{apply:true,expectedPlan:repeat.plan_sha256}),/No pending/);
 assert.equal(db.writes,8);
});
test('all historical manifests are independently pinned',()=>{
 for(let i=0;i<history.length;i++){
  const changed=structuredClone(args);changed[i].profiles[0].name='Tampered';
  assert.throws(()=>validateInputs(...changed),i===0?/baseline changed/:/supplemental manifest changed/);
 }
});
test('new contact or date drift rejected',()=>{
 for(const [key,v] of [['email','guess@other.org'],['checked_on','2026-12-22']]){
  const changed=structuredClone(args);changed.at(-1).profiles[0][key]=v;
  assert.throws(()=>validateInputs(...changed),/reviewed manifest changed/);
 }
});
test('each alias, domain, email, phone and external ID collision blocks the batch',async()=>{
 const db=mock(),cases=[
  [
    0,
    {
      "vendor_name": "Princeton Strategies LLC"
    }
  ],
  [
    0,
    {
      "vendor_name": "Princeton Strategies Inc"
    }
  ],
  [
    0,
    {
      "phone": "6785887316"
    }
  ],
  [
    0,
    {
      "website": "https://www.princetonstrategies.com/"
    }
  ],
  [
    0,
    {
      "email": "CONTACT@PRINCETONSTRATEGIES.COM"
    }
  ],
  [
    0,
    {
      "phone": "+1 (215) 402-7116"
    }
  ],
  [
    0,
    {
      "external_id": "directory:web:princetonstrategies.com"
    }
  ],
  [
    1,
    {
      "vendor_name": "Sapphire Strategies Political Consulting"
    }
  ],
  [
    1,
    {
      "vendor_name": "Sapphire Strategies Political Consulting LLC"
    }
  ],
  [
    1,
    {
      "vendor_name": "Sapphire Strategies LLC"
    }
  ],
  [
    1,
    {
      "website": "https://claytonherbst.org/"
    }
  ],
  [
    1,
    {
      "phone": "6364454083"
    }
  ],
  [
    1,
    {
      "email": "PRESS@SAPPHIRESTRATEGIES.ORG"
    }
  ],
  [
    1,
    {
      "website": "https://www.sapphirestrategies.org/contact"
    }
  ],
  [
    1,
    {
      "email": "INFO@SAPPHIRESTRATEGIES.ORG"
    }
  ],
  [
    1,
    {
      "phone": "+1 (573) 276-8149"
    }
  ],
  [
    1,
    {
      "external_id": "directory:web:sapphirestrategies.org"
    }
  ],
  [
    2,
    {
      "vendor_name": "One Boot Strategies LLC"
    }
  ],
  [
    2,
    {
      "vendor_name": "OneBoot Strategies"
    }
  ],
  [
    2,
    {
      "vendor_name": "One Boot Strategies Inc"
    }
  ],
  [
    2,
    {
      "website": "https://onebootstrategies.com/"
    }
  ],
  [
    2,
    {
      "email": "INFO@ONEBOOTSTRATEGIES.COM"
    }
  ],
  [
    2,
    {
      "phone": "+1 (202) 845-4505"
    }
  ],
  [
    2,
    {
      "external_id": "directory:web:onebootstrategies.com"
    }
  ],
  [
    3,
    {
      "vendor_name": "TX Public Affairs LLC"
    }
  ],
  [
    3,
    {
      "vendor_name": "T X Public Affairs Inc"
    }
  ],
  [
    3,
    {
      "vendor_name": "Texas Public Affairs"
    }
  ],
  [
    3,
    {
      "vendor_name": "TXPA"
    }
  ],
  [
    3,
    {
      "website": "https://www.txpublicaffairs.com/"
    }
  ],
  [
    3,
    {
      "email": "INFO@TXPUBLICAFFAIRS.COM"
    }
  ],
  [
    3,
    {
      "phone": "+1 (512) 344-9121"
    }
  ],
  [
    3,
    {
      "external_id": "directory:web:txpublicaffairs.com"
    }
  ],
  [
    4,
    {
      "vendor_name": "JTD Strategies LLC"
    }
  ],
  [
    4,
    {
      "vendor_name": "JTD Strategies Inc"
    }
  ],
  [
    4,
    {
      "vendor_name": "Vör Global Advisory"
    }
  ],
  [
    4,
    {
      "vendor_name": "Vor Global Advisory"
    }
  ],
  [
    4,
    {
      "website": "https://vorglobal.com/"
    }
  ],
  [
    4,
    {
      "website": "https://meettex.com/"
    }
  ],
  [
    4,
    {
      "email": "TEX@JTDSTRATEGIES.COM"
    }
  ],
  [
    4,
    {
      "website": "https://www.jtdstrategies.com/"
    }
  ],
  [
    4,
    {
      "email": "INFO@JTDSTRATEGIES.COM"
    }
  ],
  [
    4,
    {
      "phone": "+1 (202) 753-0007"
    }
  ],
  [
    4,
    {
      "external_id": "directory:web:jtdstrategies.com"
    }
  ],
  [
    5,
    {
      "vendor_name": "Taylor Public Affairs"
    }
  ],
  [
    5,
    {
      "vendor_name": "Taylor Public Affairs Group LLC"
    }
  ],
  [
    5,
    {
      "vendor_name": "Taylor Public Affairs LLC"
    }
  ],
  [
    5,
    {
      "website": "https://taylorpublicaffairs.com/"
    }
  ],
  [
    5,
    {
      "email": "INFO@TAYLORPUBLICAFFAIRS.COM"
    }
  ],
  [
    5,
    {
      "phone": "+1 (603) 496-6961"
    }
  ],
  [
    5,
    {
      "external_id": "directory:web:taylorpublicaffairs.com"
    }
  ],
  [
    6,
    {
      "vendor_name": "Valcour"
    }
  ],
  [
    6,
    {
      "vendor_name": "Valcour Global Public Strategy"
    }
  ],
  [
    6,
    {
      "vendor_name": "Valcour Global Public Strategy LLC"
    }
  ],
  [
    6,
    {
      "website": "https://www.valcourllc.com/"
    }
  ],
  [
    6,
    {
      "email": "ADMIN@VALCOURLLC.COM"
    }
  ],
  [
    6,
    {
      "phone": "+1 (202) 600-7791"
    }
  ],
  [
    6,
    {
      "external_id": "directory:web:valcourllc.com"
    }
  ],
  [
    7,
    {
      "vendor_name": "Schrayer & Associates"
    }
  ],
  [
    7,
    {
      "vendor_name": "Schrayer and Associates Inc"
    }
  ],
  [
    7,
    {
      "vendor_name": "Schrayer and Associates"
    }
  ],
  [
    7,
    {
      "website": "https://schrayer.com/"
    }
  ],
  [
    7,
    {
      "email": "INFO@SCHRAYER.COM"
    }
  ],
  [
    7,
    {
      "phone": "+1 (202) 689-8900"
    }
  ],
  [
    7,
    {
      "external_id": "directory:web:schrayer.com"
    }
  ]
];
 cases.forEach(([_,fields],i)=>db.rows.push(manual(990+i,fields)));
 const p=await run(db);assert.equal(p.conflicts,8);
 cases.forEach(([target],i)=>assert.ok(p.actions[target].collision_ids.includes(990+i),'missing collision '+i));
 await assert.rejects(run(db,{apply:true,expectedPlan:p.plan_sha256}),/conflicts/);
 assert.equal(db.writes,0);assert.equal(db.calls.at(-1),SQL.rollback);
});
for(const [label,mutate] of [
 ['tenant scope',db=>db.cols.push('tenant_id')],['firm scope',db=>db.cols.push('firm_id')],['workspace scope',db=>db.cols.push('workspace_id')],
 ['missing schema',db=>db.cols.pop()],['missing base profile',db=>db.rows.shift()],['missing Batch 92 vendor',db=>db.rows.pop()],
 ['renamed baseline',db=>db.rows[0].name='Wrong'],['duplicate ID',db=>db.rows[1].id=db.rows[0].id],['row cap',db=>db.rows=Array(10001).fill(db.rows[0])]
]){
 test('fails closed: '+label,async()=>{const db=mock();mutate(db);await assert.rejects(run(db));assert.equal(db.writes,0);assert.equal(db.calls.at(-1),SQL.rollback);});
}
test('approval hash required before connecting',async()=>{const db=mock();await assert.rejects(run(db,{apply:true}));assert.equal(db.connected,0);});
test('stale approval blocked',async()=>{const db=mock(),p=await run(db);db.rows[0].version='99';await assert.rejects(run(db,{apply:true,expectedPlan:p.plan_sha256}),/changed/);assert.equal(db.writes,0);});
for(const prop of ['fail','corruptExisting','corruptNew']){
 test('transaction rolls back on '+prop,async()=>{const db=mock(),old=structuredClone(db.rows),p=await run(db);db[prop]=prop==='fail'?3:true;await assert.rejects(run(db,{apply:true,expectedPlan:p.plan_sha256}));assert.equal(db.calls.at(-1),SQL.rollback);assert.deepEqual(db.rows,old);});
}
