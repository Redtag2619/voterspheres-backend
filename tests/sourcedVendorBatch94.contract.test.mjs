import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateInputs,planBatch94,runBatch94,SQL} from '../services/sourcedVendorBatch94.js';
const json=p=>JSON.parse(readFileSync(new URL(p,import.meta.url),'utf8'));
const base=json('../data/sourcedVendorImport.json'),prior=json('../data/sourcedVendorImportBatch68.json'),batch69=json('../data/sourcedVendorImportBatch69.json'),batch70=json('../data/sourcedVendorImportBatch70.json'),batch71=json('../data/sourcedVendorImportBatch71.json'),batch72=json('../data/sourcedVendorImportBatch72.json'),batch73=json('../data/sourcedVendorImportBatch73.json'),batch74=json('../data/sourcedVendorImportBatch74.json'),batch75=json('../data/sourcedVendorImportBatch75.json'),batch76=json('../data/sourcedVendorImportBatch76.json'),batch77=json('../data/sourcedVendorImportBatch77.json'),batch78=json('../data/sourcedVendorImportBatch78.json'),batch79=json('../data/sourcedVendorImportBatch79.json'),batch80=json('../data/sourcedVendorImportBatch80.json'),batch81=json('../data/sourcedVendorImportBatch81.json'),batch82=json('../data/sourcedVendorImportBatch82.json'),batch83=json('../data/sourcedVendorImportBatch83.json'),batch84=json('../data/sourcedVendorImportBatch84.json'),batch85=json('../data/sourcedVendorImportBatch85.json'),batch86=json('../data/sourcedVendorImportBatch86.json'),batch87=json('../data/sourcedVendorImportBatch87.json'),batch88=json('../data/sourcedVendorImportBatch88.json'),batch89=json('../data/sourcedVendorImportBatch89.json'),batch90=json('../data/sourcedVendorImportBatch90.json'),batch91=json('../data/sourcedVendorImportBatch91.json'),batch92=json('../data/sourcedVendorImportBatch92.json'),batch93=json('../data/sourcedVendorImportBatch93.json'),batch=json('../data/sourcedVendorImportBatch94.json');
const fixture=[...base.profiles,...prior.profiles,...batch69.profiles,...batch70.profiles,...batch71.profiles,...batch72.profiles,...batch73.profiles,...batch74.profiles,...batch75.profiles,...batch76.profiles,...batch77.profiles,...batch78.profiles,...batch79.profiles,...batch80.profiles,...batch81.profiles,...batch82.profiles,...batch83.profiles,...batch84.profiles,...batch85.profiles,...batch86.profiles,...batch87.profiles,...batch88.profiles,...batch89.profiles,...batch90.profiles,...batch91.profiles,...batch92.profiles,...batch93.profiles].map((p,i)=>({...p,id:i+3,source:base.source,vendor_name:p.name,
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
const history=[base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch75,batch76,batch77,batch78,batch79,batch80,batch81,batch82,batch83,batch84,batch85,batch86,batch87,batch88,batch89,batch90,batch91,batch92,batch93];
const args=[...history,batch];
const run=(db,options)=>runBatch94(db,...args,options);
const manual=(id,fields={})=>({...fixture[0],id,external_id:'manual:'+id,source:'manual',name:'Unrelated '+id,vendor_name:'Unrelated '+id,website:'https://unrelated'+id+'.example.org',email:null,phone:null,...fields});

test('all 981 historical profiles and nineteen new published contacts validate',()=>{
 validateInputs(...args);
 assert.equal(fixture.length,981);assert.equal(batch.profiles.length,19);
 assert.ok(batch.profiles.every(p=>p.checked_on==='2026-12-23'&&p.fec_identity_status==='not_linked'&&p.phone&&p.email));
 assert.equal(new Set([...fixture,...batch.profiles].map(p=>p.external_id)).size,1000);
});
test('production-shaped preview, insertion, repeat, and all prior contact improvements preserved',async()=>{
 const db=mock();
 let offset=0;for(const m of history){db.rows[offset].email='enriched'+offset+'@example.org';offset+=m.profiles.length;}
 db.rows[773].phone='202-555-0100';
 db.rows.find(r=>r.external_id==='directory:web:mailingcenter.net').phone='214-747-6244';
 db.rows.push(manual(1),manual(2));db.rows.sort((a,b)=>a.id-b.id);
 const old=structuredClone(db.rows),p=await run(db);
 assert.equal(p.batch,94);
 assert.deepEqual([p.inserts,p.preserved,p.conflicts,p.records_inserted,p.scanned_vendor_rows],[19,981,0,0,983]);
 assert.equal(db.calls[0],SQL.beginRead);assert.equal(db.calls.at(-1),SQL.rollback);assert.equal(db.writes,0);
 assert.equal((await run(db)).plan_sha256,p.plan_sha256);
 const result=await run(db,{apply:true,expectedPlan:p.plan_sha256});
 assert.equal(result.records_inserted,19);assert.equal(result.verified_preserved_after,1000);
 assert.deepEqual(db.rows.slice(0,983),old);assert.equal(db.rows.length,1002);
 assert.ok(db.calls.includes(SQL.beginWrite));assert.ok(db.calls.includes(SQL.lock));
 const repeat=await run(db);
 assert.deepEqual([repeat.inserts,repeat.preserved,repeat.conflicts,repeat.records_inserted],[0,1000,0,0]);
 await assert.rejects(run(db,{apply:true,expectedPlan:repeat.plan_sha256}),/No pending/);
 assert.equal(db.writes,19);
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
      "vendor_name": "ABC Signs"
    }
  ],
  [
    0,
    {
      "vendor_name": "ABC Sign Shop"
    }
  ],
  [
    0,
    {
      "phone": "8777446750"
    }
  ],
  [
    0,
    {
      "website": "https://abcsigns.biz/"
    }
  ],
  [
    0,
    {
      "email": "SALES@ABCSIGNS.BIZ"
    }
  ],
  [
    0,
    {
      "phone": "+1 (251) 342-3429"
    }
  ],
  [
    0,
    {
      "external_id": "directory:web:abcsigns.biz"
    }
  ],
  [
    1,
    {
      "vendor_name": "Sign Depot"
    }
  ],
  [
    1,
    {
      "vendor_name": "YardSignWholesale"
    }
  ],
  [
    1,
    {
      "vendor_name": "Solution Graphics"
    }
  ],
  [
    1,
    {
      "vendor_name": "Sign Depot Co - Viet Plaza Orlando"
    }
  ],
  [
    1,
    {
      "website": "https://supersavingsign.com/"
    }
  ],
  [
    1,
    {
      "phone": "8774187446"
    }
  ],
  [
    1,
    {
      "website": "https://www.yardsignwholesale.com/mabout.php"
    }
  ],
  [
    1,
    {
      "email": "DESIGNMYSIGN@GMAIL.COM"
    }
  ],
  [
    1,
    {
      "phone": "+1 (407) 894-0090"
    }
  ],
  [
    1,
    {
      "external_id": "directory:web:yardsignwholesale.com"
    }
  ],
  [
    2,
    {
      "vendor_name": "Delivery Signs"
    }
  ],
  [
    2,
    {
      "vendor_name": "The Yard Signs"
    }
  ],
  [
    2,
    {
      "vendor_name": "TheYardSigns"
    }
  ],
  [
    2,
    {
      "website": "https://theyardsigns.com/"
    }
  ],
  [
    2,
    {
      "phone": "8555966381"
    }
  ],
  [
    2,
    {
      "website": "https://www.deliverysigns.com/"
    }
  ],
  [
    2,
    {
      "email": "SIGNS@DELIVERYSIGNS.COM"
    }
  ],
  [
    2,
    {
      "phone": "+1 (321) 206-5288"
    }
  ],
  [
    2,
    {
      "external_id": "directory:web:deliverysigns.com"
    }
  ],
  [
    3,
    {
      "vendor_name": "Campaign Graphics Inc"
    }
  ],
  [
    3,
    {
      "vendor_name": "Campaign Graphics LLC"
    }
  ],
  [
    3,
    {
      "phone": "8008829444"
    }
  ],
  [
    3,
    {
      "website": "https://campaigngraphics.com/about-us/"
    }
  ],
  [
    3,
    {
      "email": "SALES@CAMPAIGNGRAPHICS.COM"
    }
  ],
  [
    3,
    {
      "phone": "+1 (800) 886-1707"
    }
  ],
  [
    3,
    {
      "external_id": "directory:web:campaigngraphics.com"
    }
  ],
  [
    4,
    {
      "vendor_name": "Pitta Law"
    }
  ],
  [
    4,
    {
      "vendor_name": "Pitta LLP Law Firm"
    }
  ],
  [
    4,
    {
      "website": "https://www.pittalaw.com/political-campaign-compliance/"
    }
  ],
  [
    4,
    {
      "email": "INFO@PITTALAW.COM"
    }
  ],
  [
    4,
    {
      "phone": "+1 (212) 257-3973"
    }
  ],
  [
    4,
    {
      "external_id": "directory:web:pittalaw.com"
    }
  ],
  [
    5,
    {
      "vendor_name": "NY Election Law"
    }
  ],
  [
    5,
    {
      "vendor_name": "New York Election Law"
    }
  ],
  [
    5,
    {
      "vendor_name": "Aaron Foldenauer Law"
    }
  ],
  [
    5,
    {
      "vendor_name": "Law Office of Aaron Foldenauer"
    }
  ],
  [
    5,
    {
      "vendor_name": "NYElectionLaw.com"
    }
  ],
  [
    5,
    {
      "website": "https://nyelectionlaw.com/contact/"
    }
  ],
  [
    5,
    {
      "email": "INFO@NYELECTIONLAW.COM"
    }
  ],
  [
    5,
    {
      "phone": "+1 (212) 961-6505"
    }
  ],
  [
    5,
    {
      "external_id": "directory:web:nyelectionlaw.com"
    }
  ],
  [
    6,
    {
      "vendor_name": "In Compliance"
    }
  ],
  [
    6,
    {
      "vendor_name": "InCompliance Inc"
    }
  ],
  [
    6,
    {
      "website": "https://www.incompliance.net/about"
    }
  ],
  [
    6,
    {
      "email": "INFO@INCOMPLIANCE.NET"
    }
  ],
  [
    6,
    {
      "phone": "+1 (702) 259-5559"
    }
  ],
  [
    6,
    {
      "external_id": "directory:web:incompliance.net"
    }
  ],
  [
    7,
    {
      "vendor_name": "Absolute Print"
    }
  ],
  [
    7,
    {
      "vendor_name": "Absolute Solutions Inc"
    }
  ],
  [
    7,
    {
      "website": "https://absolute-print.com/"
    }
  ],
  [
    7,
    {
      "email": "INFO@ABSOLUTE-PRINT.COM"
    }
  ],
  [
    7,
    {
      "phone": "+1 (866) 939-9901"
    }
  ],
  [
    7,
    {
      "external_id": "directory:web:absolute-print.com"
    }
  ],
  [
    8,
    {
      "vendor_name": "Campaign Technology Professionals"
    }
  ],
  [
    8,
    {
      "vendor_name": "CTP Oklahoma"
    }
  ],
  [
    8,
    {
      "website": "https://www.ctpok.net/"
    }
  ],
  [
    8,
    {
      "email": "INFO@CTPOK.NET"
    }
  ],
  [
    8,
    {
      "phone": "+1 (405) 286-2686"
    }
  ],
  [
    8,
    {
      "external_id": "directory:web:ctpok.net"
    }
  ],
  [
    9,
    {
      "vendor_name": "Image Pointe Inc"
    }
  ],
  [
    9,
    {
      "vendor_name": "Dignity Apparel"
    }
  ],
  [
    9,
    {
      "phone": "8669015955"
    }
  ],
  [
    9,
    {
      "phone": "8669015505"
    }
  ],
  [
    9,
    {
      "website": "https://imagepointe.com/political-campaigns/"
    }
  ],
  [
    9,
    {
      "email": "SALES@IMAGEPOINTE.COM"
    }
  ],
  [
    9,
    {
      "phone": "+1 (866) 501-3485"
    }
  ],
  [
    9,
    {
      "external_id": "directory:web:imagepointe.com"
    }
  ],
  [
    10,
    {
      "vendor_name": "Election Source"
    }
  ],
  [
    10,
    {
      "vendor_name": "MC&E Inc"
    }
  ],
  [
    10,
    {
      "vendor_name": "MC&E"
    }
  ],
  [
    10,
    {
      "vendor_name": "MC&E Inc / ElectionSource"
    }
  ],
  [
    10,
    {
      "website": "https://ballotchart.com/"
    }
  ],
  [
    10,
    {
      "website": "https://electionsource.com/pages/union-elections"
    }
  ],
  [
    10,
    {
      "email": "INFO@ELECTIONSOURCE.COM"
    }
  ],
  [
    10,
    {
      "phone": "+1 (888) 742-8037"
    }
  ],
  [
    10,
    {
      "external_id": "directory:web:electionsource.com"
    }
  ],
  [
    11,
    {
      "vendor_name": "Votrite LLC"
    }
  ],
  [
    11,
    {
      "vendor_name": "VoteRite Inc"
    }
  ],
  [
    11,
    {
      "vendor_name": "VotRite Electronic Voting Technology"
    }
  ],
  [
    11,
    {
      "website": "https://votrite.com/"
    }
  ],
  [
    11,
    {
      "website": "https://votritemobil.com/"
    }
  ],
  [
    11,
    {
      "website": "https://mobilevotingbyvotrite.com/"
    }
  ],
  [
    11,
    {
      "website": "https://voterite.com/our-company/"
    }
  ],
  [
    11,
    {
      "email": "INFO@VOTRITE.COM"
    }
  ],
  [
    11,
    {
      "phone": "+1 (516) 414-1874"
    }
  ],
  [
    11,
    {
      "external_id": "directory:web:voterite.com"
    }
  ],
  [
    12,
    {
      "vendor_name": "PoliticalLawnSigns.com"
    }
  ],
  [
    12,
    {
      "vendor_name": "Aquecs Inc"
    }
  ],
  [
    12,
    {
      "vendor_name": "Cross & Oberlie"
    }
  ],
  [
    12,
    {
      "vendor_name": "Cross and Oberlie"
    }
  ],
  [
    12,
    {
      "website": "https://promotesigns.com/"
    }
  ],
  [
    12,
    {
      "phone": "8888644114"
    }
  ],
  [
    12,
    {
      "website": "https://politicallawnsigns.com/political-campaign-packages/"
    }
  ],
  [
    12,
    {
      "email": "SALES@POLITICALLAWNSIGNS.COM"
    }
  ],
  [
    12,
    {
      "phone": "+1 (888) 414-1776"
    }
  ],
  [
    12,
    {
      "external_id": "directory:web:politicallawnsigns.com"
    }
  ],
  [
    13,
    {
      "vendor_name": "The Beanie Factory"
    }
  ],
  [
    13,
    {
      "vendor_name": "Beanie Factory"
    }
  ],
  [
    13,
    {
      "vendor_name": "Haakwear"
    }
  ],
  [
    13,
    {
      "vendor_name": "Haakwear LLC"
    }
  ],
  [
    13,
    {
      "website": "https://haakwear.com/"
    }
  ],
  [
    13,
    {
      "website": "https://tbfus.com/pages/political-campaign-promotional-products"
    }
  ],
  [
    13,
    {
      "email": "SALES@TBFUS.COM"
    }
  ],
  [
    13,
    {
      "phone": "+1 (216) 634-9025"
    }
  ],
  [
    13,
    {
      "external_id": "directory:web:tbfus.com"
    }
  ],
  [
    14,
    {
      "vendor_name": "Tigereye"
    }
  ],
  [
    14,
    {
      "vendor_name": "Tigereye Design"
    }
  ],
  [
    14,
    {
      "vendor_name": "Tiger Eye Promotions"
    }
  ],
  [
    14,
    {
      "website": "https://tigereyedesign.com/"
    }
  ],
  [
    14,
    {
      "website": "https://tigereyepromotions.com/"
    }
  ],
  [
    14,
    {
      "phone": "8008443739"
    }
  ],
  [
    14,
    {
      "website": "https://promo.tigereyepromotions.com/"
    }
  ],
  [
    14,
    {
      "email": "INFO@TIGEREYEPROMOTIONS.COM"
    }
  ],
  [
    14,
    {
      "phone": "+1 (937) 547-4800"
    }
  ],
  [
    14,
    {
      "external_id": "directory:web:promo.tigereyepromotions.com"
    }
  ],
  [
    15,
    {
      "vendor_name": "Yes Elections"
    }
  ],
  [
    15,
    {
      "vendor_name": "Election America"
    }
  ],
  [
    15,
    {
      "vendor_name": "Election-America"
    }
  ],
  [
    15,
    {
      "vendor_name": "Election America Inc"
    }
  ],
  [
    15,
    {
      "vendor_name": "Election-America Inc"
    }
  ],
  [
    15,
    {
      "website": "https://election-america.com/"
    }
  ],
  [
    15,
    {
      "website": "https://electionamerica.com/"
    }
  ],
  [
    15,
    {
      "website": "https://www.yeselections.com/contact"
    }
  ],
  [
    15,
    {
      "email": "INFO@YESELECTIONS.COM"
    }
  ],
  [
    15,
    {
      "phone": "+1 (866) 514-2995"
    }
  ],
  [
    15,
    {
      "external_id": "directory:web:yeselections.com"
    }
  ],
  [
    16,
    {
      "vendor_name": "PoliticalSign.com"
    }
  ],
  [
    16,
    {
      "vendor_name": "Political Sign"
    }
  ],
  [
    16,
    {
      "vendor_name": "Designer Graphics"
    }
  ],
  [
    16,
    {
      "vendor_name": "Danwal LLC"
    }
  ],
  [
    16,
    {
      "vendor_name": "Danwal Inc"
    }
  ],
  [
    16,
    {
      "website": "https://danwal.com/"
    }
  ],
  [
    16,
    {
      "email": "SALES@DANWAL.COM"
    }
  ],
  [
    16,
    {
      "website": "https://www.politicalsign.com/about"
    }
  ],
  [
    16,
    {
      "email": "SALES@POLITICALSIGN.COM"
    }
  ],
  [
    16,
    {
      "phone": "+1 (903) 581-0777"
    }
  ],
  [
    16,
    {
      "external_id": "directory:web:politicalsign.com"
    }
  ],
  [
    17,
    {
      "vendor_name": "Governmental Business Systems"
    }
  ],
  [
    17,
    {
      "vendor_name": "Governmental Business Systems Inc"
    }
  ],
  [
    17,
    {
      "vendor_name": "GBS Vote"
    }
  ],
  [
    17,
    {
      "email": "SUPPORT@GBSVOTE.COM"
    }
  ],
  [
    17,
    {
      "website": "https://www.gbsvote.com/contact"
    }
  ],
  [
    17,
    {
      "email": "SALES@GBSVOTE.COM"
    }
  ],
  [
    17,
    {
      "phone": "+1 (888) 640-8683"
    }
  ],
  [
    17,
    {
      "external_id": "directory:web:gbsvote.com"
    }
  ],
  [
    18,
    {
      "vendor_name": "Tenex Software Solutions"
    }
  ],
  [
    18,
    {
      "vendor_name": "Tenex Solutions"
    }
  ],
  [
    18,
    {
      "email": "SALES@TENEXSOLUTIONS.COM"
    }
  ],
  [
    18,
    {
      "website": "https://www.tenexsolutions.com/about-us.html"
    }
  ],
  [
    18,
    {
      "email": "INFO@TENEXSOLUTIONS.COM"
    }
  ],
  [
    18,
    {
      "phone": "+1 (813) 618-3639"
    }
  ],
  [
    18,
    {
      "external_id": "directory:web:tenexsolutions.com"
    }
  ]
];
 cases.forEach(([_,fields],i)=>db.rows.push(manual(1100+i,fields)));
 const p=await run(db);assert.equal(p.conflicts,19);
 cases.forEach(([target],i)=>assert.ok(p.actions[target].collision_ids.includes(1100+i),'missing collision '+i));
 await assert.rejects(run(db,{apply:true,expectedPlan:p.plan_sha256}),/conflicts/);
 assert.equal(db.writes,0);assert.equal(db.calls.at(-1),SQL.rollback);
});
for(const [label,mutate] of [
 ['tenant scope',db=>db.cols.push('tenant_id')],['firm scope',db=>db.cols.push('firm_id')],['workspace scope',db=>db.cols.push('workspace_id')],
 ['missing schema',db=>db.cols.pop()],['missing base profile',db=>db.rows.shift()],['missing Batch 93 vendor',db=>db.rows.pop()],
 ['renamed baseline',db=>db.rows[0].name='Wrong'],['duplicate ID',db=>db.rows[1].id=db.rows[0].id],['row cap',db=>db.rows=Array(10001).fill(db.rows[0])]
]){
 test('fails closed: '+label,async()=>{const db=mock();mutate(db);await assert.rejects(run(db));assert.equal(db.writes,0);assert.equal(db.calls.at(-1),SQL.rollback);});
}
test('approval hash required before connecting',async()=>{const db=mock();await assert.rejects(run(db,{apply:true}));assert.equal(db.connected,0);});
test('stale approval blocked',async()=>{const db=mock(),p=await run(db);db.rows[0].version='99';await assert.rejects(run(db,{apply:true,expectedPlan:p.plan_sha256}),/changed/);assert.equal(db.writes,0);});
for(const prop of ['fail','corruptExisting','corruptNew']){
 test('transaction rolls back on '+prop,async()=>{const db=mock(),old=structuredClone(db.rows),p=await run(db);db[prop]=prop==='fail'?3:true;await assert.rejects(run(db,{apply:true,expectedPlan:p.plan_sha256}));assert.equal(db.calls.at(-1),SQL.rollback);assert.deepEqual(db.rows,old);});
}
