import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inputs,run,options} from '../scripts/contact-enrichment/organizations3d.mjs';
const {m,evidence}=inputs();
const initial=m.profiles.map((p,i)=>({id:i+3,external_id:p.external_id,source:m.source,
  name:p.name,vendor_name:p.name,website:p.website,phone:p.phone,email:p.email,
  category:p.category||'Political services',version:'12',updated:'baseline',
  notes_text:JSON.stringify({directory_profile:p.external_id,source_url:p.source_url,field_sources:p.field_sources,
    contact_delivery_verified:false,fec_identity_status:'not_linked',entity_type:p.entity_type,committee_id:p.committee_id,
    identity_basis:p.identity_basis,identity_source_url:p.identity_source_url,contact_purpose:p.contact_purpose,other:'preserve' })}));
import {readFileSync} from 'node:fs';
for(const file of ["evidence.json","mail3a.json","consultants3b.json","businesses3c.json"]) for(const e of JSON.parse(readFileSync(new URL('../scripts/contact-enrichment/'+file,import.meta.url)))){
 initial.find(r=>r.external_id===e.external_id)[e.field]=e.value;
}
function fake(){
  return {rows:structuredClone(initial),calls:[],writes:0,txid:12,
    target(){return this.rows.find(r=>r.external_id===evidence[0].external_id);},
    async query(q,a){
      this.calls.push(q);
      if(q.startsWith('BEGIN')){this.temp=structuredClone(this.rows);return;}
      if(q.startsWith('SET ')||q.startsWith('LOCK TABLE'))return;
      if(q==='ROLLBACK'){this.temp=null;return;}
      if(q==='COMMIT'){this.rows=this.temp;return {command:'COMMIT'};}
      if(q.includes('information_schema'))return {rows:[{column_name:this.scoped?'firm_id':'id'}]};
      if(q.startsWith('SELECT id,'))return {rows:structuredClone(this.temp)};
      if(q.startsWith('SELECT (txid'))return {rows:[{xid:String(++this.txid),at:new Date()}]};
      assert.match(q,/^UPDATE public.vendors SET /);
      assert.match(q,/xmin::text=\$4/);
      this.writes++;
      if(this.fail===this.writes)throw Error('injected failure');
      const r=this.temp.find(x=>x.id===a[0]&&x.external_id===a[1]&&x.source===a[2]&&x.version===a[3]);
      if(!r||this.stale)return {rowCount:0};
      let idx=4;
      for(const part of q.split(' SET ')[1].split(', notes=')[0].split(', ')){
        const [f,v]=part.split('=');
        assert.ok(['phone','email'].includes(f));
        if(v==='NULL'){assert.equal(r[f],a[idx]);assert.ok(q.includes(f+'=$'+(idx+1)));r[f]=null;}
        else{assert.equal(v,'$'+(idx+1));assert.ok(q.includes(f+' IS NULL'));assert.equal(r[f],null);r[f]=a[idx];}
        idx++;
      }
      r.notes_text=a[idx];r.version=String(this.txid);r.updated='updated';
      if(this.corrupt)r.name='changed';
      return {rowCount:1,rows:[{id:r.id}]};
    }};
}
const write=p=>['--apply','--expected-plan='+p.plan_sha256];
test('preview reads only and produces a stable plan',async()=>{
 const c=fake(),p=await run(c,[]);
 assert.equal(p.fields_planned,24);assert.equal(p.vendors_planned,22);
 assert.equal(p.plan_sha256,(await run(c,[])).plan_sha256);
 assert.equal(c.writes,0);assert.equal(c.calls.at(-1),'ROLLBACK');
 assert.ok(c.calls[0].endsWith('READ ONLY'));
});
test('apply, verify coverage, no repeat write, undo and preserve history',async()=>{
 const c=fake(),p=await run(c,[]),a=await run(c,write(p));
 assert.deepEqual(a.coverage,{total:773,phone:575,email:346,both:264,neither:116});
 assert.equal(c.writes,22);
 assert.equal((await run(c,[])).fields_planned,0);
 await assert.rejects(run(c,write(p)));
 const u=await run(c,['--undo']);
 await assert.rejects(run(c,['--undo',...write(p)]));
 const b=await run(c,['--undo',...write(u)]);
 assert.deepEqual(b.coverage,p.coverage);
 assert.equal(c.writes,44);
 for(const [i,r] of c.rows.entries()){
  for(const key of ['committee_id','entity_type','identity_basis','identity_source_url','contact_purpose','fec_identity_status'])
    assert.equal(JSON.parse(r.notes_text)[key],JSON.parse(initial[i].notes_text)[key]);
  assert.equal(r.phone,initial[i].phone);assert.equal(r.email,initial[i].email);
  const n=JSON.parse(r.notes_text);
  assert.equal(n.other,'preserve');assert.deepEqual(n.field_sources,m.profiles[i].field_sources);
  if(n.contact_enrichment_history)assert.deepEqual(n.contact_enrichment_history.map(h=>h.action),['fill','undo']);
 }
 assert.notEqual((await run(c,[])).plan_sha256,p.plan_sha256);
});
for(const args of [['--apply'],['--apply','--expected-plan=abc'],['--force'],['--undo','--undo'],['--expected-plan='+'a'.repeat(64)]]){
 test('reject '+args.join(' '),()=>assert.throws(()=>options(args)));
}
for(const [name,change] of Object.entries({
 outsidePhone:c=>c.rows.find(r=>r.external_id==='directory:organization:protectdemocracy.org').phone='202-222-3333',
 emailOnlyPopulated:c=>c.rows.find(r=>r.external_id==='directory:organization:yda.org').email='existing@reach.vote',
 outsideEmail:c=>c.rows.find(r=>r.external_id==='directory:organization:aflcio.org').email='new@example.org',
 duplicateEmail:c=>c.rows[0].email='INFO@CIVICNATION.ORG',
 newEmail:c=>c.target().email="info@1-vision.com",
 populated:c=>c.target().phone='202-200-4000',
 whitespace:c=>c.target().phone=' ',
 duplicate:c=>c.rows[0].phone='+1 (202) 838-6964',
 provenance:c=>c.target().notes_text='{}',
 invalidJSON:c=>c.target().notes_text='{',
 renamed:c=>c.target().vendor_name='other',
 scope:c=>c.scoped=true,
 version:c=>c.target().version='33',
 duplicateID:c=>c.rows.push(c.target()),
 unrelatedSource:c=>c.target().source='other',
 missing:c=>c.rows.shift(),
 partialFailure:c=>c.fail=3,
 zeroUpdated:c=>c.stale=true,
 verification:c=>c.corrupt=true
})){
 test('rollback on '+name,async()=>{
  const c=fake(),p=await run(c,[]);change(c);
  const old=structuredClone(c.rows);
  await assert.rejects(run(c,write(p)));
  assert.equal(c.calls.at(-1),'ROLLBACK');assert.deepEqual(c.rows,old);
 });
}
test('later edit blocks undo',async()=>{
 const c=fake();await run(c,write(await run(c,[])));
 const u=await run(c,['--undo']);c.target().version='999';
 await assert.rejects(run(c,['--undo',...write(u)]));assert.equal(c.writes,22);
});

test('post-3C baseline and approved split',async()=>{
 const p=await run(fake(),[]);
 assert.deepEqual(p.coverage,{total:773,phone:560,email:337,both:262,neither:138});
 const changes=p.proposals.flatMap(v=>v.changes);
 assert.equal(changes.filter(x=>x.field==='phone').length,15);
 assert.equal(changes.filter(x=>x.field==='email').length,9);
 assert.ok(changes.every(x=>x.from===null));
 assert.equal(p.proposals.filter(x=>x.changes.length===2).length,2);
});

for(const [key,value] of Object.entries({committee_id:'C00000001',identity_source_url:'https://example.org',entity_type:'business',contact_purpose:'general_business',fec_identity_status:'linked'})){
 test('committee identity drift blocks preview: '+key,async()=>{
  const c=fake(),r=c.rows.find(x=>x.external_id==='directory:fec:C00487470');
  r.notes_text=JSON.stringify({...JSON.parse(r.notes_text),[key]:value});
  await assert.rejects(run(c,[]),/provenance/);
  assert.equal(c.writes,0);
 });
}
