import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import * as helpers from '../services/opportunityWorkflow.js';
const read=file=>fs.readFileSync(new URL(file,import.meta.url),'utf8');
async function moduleFrom(file,deps){
  globalThis.__vendorActionDeps=deps;
  const source=read(file).replace(/import\s*\{([^}]+)\}\s*from\s*['"][^'"]+['"];?/g,(_,names)=>`const {${names}}=globalThis.__vendorActionDeps;`);
  return import('data:text/javascript;base64,'+Buffer.from(source+'\n//'+Math.random()).toString('base64'));
}
test('payee references preserve exact name and cycle; invalid or cross-type identifiers are rejected',()=>{
  const key=JSON.stringify([2024,'Reported & Sons, LLC']);assert.deepEqual(helpers.reference({kind:'vendor_payee',key}),{kind:'vendor_payee',key});
  assert.notEqual(helpers.reference({kind:'vendor_payee',key:JSON.stringify([2026,'Reported & Sons, LLC'])}).key,key);
  for(const key of ['fec-vendor-1','[2025,"Name"]','[2026,""]','[2026,"Name",1]','["2026","Name"]'])assert.throws(()=>helpers.reference({kind:'vendor_payee',key}),e=>e.statusCode===400);
  assert.throws(()=>helpers.reference({kind:'vendor',key:'fec-vendor-1'}));
});
test('payee reader uses existing bounded reviewed-source wrapper with exact parameterized scope and no totals',async()=>{
  const events=[];const m=await moduleFrom('../services/vendorPayeeOpportunity.js',{pool:{},withVendorRead:null,vendorSpendReadSql:null,...helpers});
  const db={};const reader=m.createVendorPayeeReader(db,async(p,work)=>{assert.equal(p,db);events.push('bounded');return work({query:async(sql,args)=>{events.push({sql,args});return {rows:[{vendor_name:"X' OR true",cycle:2024,payee_state:'TX',committee_id:'C00000001',purpose:'Mail'}]};}});},sql=>{events.push('review_wrapper');return sql;});
  const ref={kind:'vendor_payee',key:JSON.stringify([2024,"X' OR true"])};const result=await reader(ref);
  assert.equal(events[0],'bounded');assert.equal(events[1],'review_wrapper');assert.deepEqual(events[2].args,['',"X' OR true",'',2024,26]);assert(!events[2].sql.includes("X' OR true"));assert.match(events[2].sql,/LIMIT \$5/);assert.doesNotMatch(events[2].sql,/SUM\(|CREATE|ALTER|INSERT|UPDATE |DELETE/);
  assert.equal(result.fields.identity_status,'unresolved_payee_group');assert.equal(result.fields.cycle,2024);assert.equal(result.fields.source_rows_shown,1);assert.match(result.policy,/not a verified firm/);assert(!('contract_value' in result.fields));assert.equal(result.links.length,1);
});
test('reader discloses truncation, changes hashes with source changes, and rejects empty results',async()=>{
  const m=await moduleFrom('../services/vendorPayeeOpportunity.js',{pool:{},withVendorRead:null,vendorSpendReadSql:null,...helpers});
  let rows=Array.from({length:26},(_,i)=>({vendor_name:'Payee',cycle:2026,payee_city:'City '+i,committee_id:'C00000001'}));
  const reader=m.createVendorPayeeReader({},async(_,work)=>work({query:async()=>({rows})}),sql=>sql),ref={kind:'vendor_payee',key:'[2026,"Payee"]'};
  const a=await reader(ref);assert.equal(a.fields.source_rows_shown,25);assert(a.fields.source_rows_truncated);rows[0].payee_city='Changed';assert.notEqual((await reader(ref)).hash,a.hash);rows=[];await assert.rejects(reader(ref),e=>e.statusCode===404);
});
test('new payee kind delegates to server reader and never attempts numeric vendor/name identity mapping',async()=>{
  const ref={kind:'vendor_payee',key:'[2026,"Payee"]'},snapshot={reference:ref,name:'Payee',fields:{source:'fec_schedule_b',cycle:2026,identity_status:'unresolved_payee_group'},hash:'snapshot'};
  let calls=0;const db={query:()=>{throw Error('Unexpected table read');}};
  const m=await moduleFrom('../services/opportunityWorkflow.service.js',{pool:db,getDirectMailDirectory:()=>({results:[]}),getSharedConsultantEvidence:()=>({}),readVendorPayeeOpportunity:async actual=>{calls++;assert.deepEqual(actual,ref);return snapshot;},...helpers});
  const service=m.createOpportunityWorkflow(db);assert.deepEqual(await service.preview({id:2,firm_id:7},ref),snapshot);assert.equal(calls,1);
});
test('migration expands eligible reference types without rewriting opportunities or source records',()=>{
  const sql=read('../db/migrations/20261213_vendor_payee_opportunities.sql');assert.match(sql,/'vendor_payee'/);assert.doesNotMatch(sql,/DELETE FROM|UPDATE |DROP TABLE|CREATE TABLE/);
  const service=read('../services/opportunityWorkflow.service.js');assert.match(service,/if\(ref.kind==='vendor_payee'\)return payee\(ref\)/);assert.match(service,/WHERE firm_id=\$1 AND entity_kind=\$2 AND entity_key=\$3/);
});
