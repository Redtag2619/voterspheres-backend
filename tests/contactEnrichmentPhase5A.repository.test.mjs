// Intentionally requires the actual backend's Phase 1–4 files.
// Runs in the backend or installer's isolated staging directory. No database.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {repositoryDependencies,run,SQL,PHASE4_BASELINE,CATEGORIES} from '../scripts/contact-enrichment/recovery5a.mjs';
import {inputs} from '../scripts/contact-enrichment/email4.mjs';

const deps=await repositoryDependencies();
const {m,evidence}=inputs();
const rows=m.profiles.map((p,i)=>({id:i+3,external_id:p.external_id,source:m.source,
  name:p.name,vendor_name:p.name,website:p.website,phone:p.phone,email:p.email,
  category:p.category||'Political services',version:'12',updated:'fixture',
  notes_text:JSON.stringify({directory_profile:p.external_id,source_url:p.source_url,field_sources:p.field_sources,
    contact_delivery_verified:false,fec_identity_status:'not_linked',entity_type:p.entity_type,committee_id:p.committee_id,
    identity_basis:p.identity_basis,identity_source_url:p.identity_source_url,contact_purpose:p.contact_purpose})}));
const byId=new Map(rows.map(r=>[r.external_id,r]));
function applyFixture(items){
  for(const e of items){
    const r=byId.get(e.external_id);
    assert.ok(r,'Evidence target missing from manifest');
    assert.equal(r[e.field],null,'Fixture would overwrite populated field');
    r[e.field]=e.value;
    const n=JSON.parse(r.notes_text);
    n.field_sources[e.field]=e.source;
    r.notes_text=JSON.stringify(n);
  }
}
for(const name of ['evidence.json','mail3a.json','consultants3b.json','businesses3c.json','organizations3d.json']){
  applyFixture(JSON.parse(readFileSync(new URL('../scripts/contact-enrichment/'+name,import.meta.url))));
}
for(const category of CATEGORIES)applyFixture(evidence[category]);
const cols=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'];
function mock(){
  return {calls:[],async query(q){
    this.calls.push(q);
    assert.ok(Object.values(SQL).includes(q));
    if(q===SQL.schema)return {rows:cols.map(column_name=>({column_name}))};
    if(q===SQL.inventory)return {rows:structuredClone(rows)};
    return {};
  }};
}
test('Phase 4 production coverage reproduced on actual backend fixtures',async()=>{
  const client=mock();
  const report=await run(client,[],deps);
  for(const [key,value] of Object.entries(PHASE4_BASELINE))assert.equal(report.coverage[key],value,key);
  assert.equal(report.coverage.phone_only,263);assert.equal(report.coverage.email_only,82);
  assert.equal(report.coverage.missing_email,379);assert.equal(report.coverage.missing_phone,198);
  assert.equal(report.coverage.incomplete,461);
  assert.equal(report.phase4_baseline_matches,true);
  assert.equal(report.selected_records,116);
  assert.equal(report.records.length,116);
  assert.equal(report.prior_audit_held,0);
  assert.ok(report.records.every(r=>r.phone_state!=='present'&&r.email_state!=='present'));
  assert.equal(new Set(report.records.map(r=>r.external_id)).size,116);
  assert.equal(client.calls.at(-1),SQL.rollback);
  assert.equal(report.fields_written,0);
});
test('category inventory reconciles all 773 records and 116 no-contact gaps',async()=>{
  const summary=await run(mock(),['--summary'],deps);
  let count=0;
  for(const category of CATEGORIES){
    const report=await run(mock(),['--category='+category],deps);
    assert.equal(report.selected_records,summary.by_category[category].neither);
    assert.equal(report.inventory_sha256,summary.inventory_sha256);
    count+=report.selected_records;
  }
  assert.equal(count,116);
  assert.equal(Object.values(summary.by_category).reduce((n,r)=>n+r.total,0),773);
  assert.deepEqual(CATEGORIES.map(k=>summary.by_category[k].total),[200,201,150,222]);
});
