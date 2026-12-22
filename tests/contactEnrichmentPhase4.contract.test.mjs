import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inputs,run,options} from '../scripts/contact-enrichment/email4.mjs';
const {m,evidence}=inputs();
const initial=m.profiles.map((p,i)=>({id:i+3,external_id:p.external_id,source:m.source,
  name:p.name,vendor_name:p.name,website:p.website,phone:p.phone,email:p.email,
  category:p.category||'Political services',version:'12',updated:'baseline',
  notes_text:JSON.stringify({directory_profile:p.external_id,source_url:p.source_url,field_sources:p.field_sources,
    contact_delivery_verified:false,fec_identity_status:'not_linked',entity_type:p.entity_type,committee_id:p.committee_id,
    identity_basis:p.identity_basis,identity_source_url:p.identity_source_url,contact_purpose:p.contact_purpose,other:'preserve' })}));
import {readFileSync} from 'node:fs';
for(const file of ["evidence.json","mail3a.json","consultants3b.json","businesses3c.json","organizations3d.json"]) for(const e of JSON.parse(readFileSync(new URL('../scripts/contact-enrichment/'+file,import.meta.url)))){
 const row=initial.find(r=>r.external_id===e.external_id);
 row[e.field]=e.value;
 const n=JSON.parse(row.notes_text);
 n.field_sources[e.field]=e.source;
 n.contact_enrichment_history=[{batch:file,action:'fill'}];
 row.notes_text=JSON.stringify(n);
}
function fake(category){
  return {rows:structuredClone(initial),calls:[],writes:0,txid:12,
    target(){return this.rows.find(r=>r.external_id===evidence[category][0].external_id);},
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
        assert.equal(f,'email');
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

const counts={"mail": 17, "consultants": 7, "businesses": 10, "organizations": 14};
for(const category of Object.keys(counts)){
 const count=counts[category];
 const plan=c=>run(c,[category]);
 test(category+' preview, apply, repeat and undo',async()=>{
  const c=fake(category),p=await plan(c),old=structuredClone(c.rows);
  assert.equal(p.fields_planned,count);
  assert.equal(p.vendors_planned,count);
  assert.equal(p.plan_sha256,(await plan(c)).plan_sha256);
  assert.equal(c.writes,0);assert.ok(c.calls[0].endsWith('READ ONLY'));
  assert.equal(c.calls.at(-1),'ROLLBACK');
  assert.deepEqual(p.coverage,{total:773,phone:575,email:346,both:264,neither:116});
  assert.ok(p.proposals.every(v=>v.changes.length===1&&v.changes[0].field==='email'&&v.changes[0].from===null));
  const result=await run(c,[category,...write(p)]);
  assert.deepEqual(result.coverage,{...p.coverage,email:346+count,both:264+count});
  assert.equal(c.writes,count);
  assert.equal((await plan(c)).action,'already_applied');
  await assert.rejects(run(c,[category,...write(p)]));
  const u=await run(c,[category,'--undo']);
  await assert.rejects(run(c,[category,'--undo',...write(p)]));
  assert.deepEqual((await run(c,[category,'--undo',...write(u)])).coverage,p.coverage);
  c.rows.forEach((r,i)=>{
    assert.equal(r.phone,old[i].phone);assert.equal(r.email,old[i].email);
    const n=JSON.parse(r.notes_text),o=JSON.parse(old[i].notes_text);
    if(r.version!==old[i].version){
      assert.deepEqual(n.contact_enrichment_history.splice(-2).map(x=>x.action),['fill','undo']);
      if(!o.contact_enrichment_history)delete n.contact_enrichment_history;
    }
    assert.deepEqual(n,o);
  });
 });
 for(const [label,change] of Object.entries({
   populated:c=>c.target().email='old@example.org',
   whitespace:c=>c.target().email=' ',
   phone:c=>c.target().phone='202-222-2222',
   missingPhone:c=>c.target().phone=null,
   source:c=>c.target().notes_text='{}',
   duplicate:c=>c.rows.find(r=>r!==c.target()).email=evidence[category][0].value.toUpperCase(),
   drift:c=>c.target().version='999',scope:c=>c.scoped=true,
   stale:c=>c.stale=true,partial:c=>c.fail=2,verification:c=>c.corrupt=true,
   rename:c=>c.target().name='someone else',
   emailSource:c=>{const n=JSON.parse(c.target().notes_text);n.field_sources.email='old';c.target().notes_text=JSON.stringify(n)}
 })){
   test(category+' rollback '+label,async()=>{
     const c=fake(category),p=await plan(c);change(c);
     const old=structuredClone(c.rows);
     await assert.rejects(run(c,[category,...write(p)]));
     assert.equal(c.calls.at(-1),'ROLLBACK');assert.deepEqual(c.rows,old);
   });
 }
 test(category+' block late undo',async()=>{
   const c=fake(category);await run(c,[category,...write(await plan(c))]);
   c.target().version='999';await assert.rejects(run(c,[category,'--undo']));
 });
}
for(const args of [[],['all'],['mail','--apply'],['mail','--force'],['mail','--undo','--undo'],['mail','--expected-plan='+'a'.repeat(64)]]){
 test('invalid CLI '+args.join(' '),()=>assert.throws(()=>options(args)));
}
test('separate approvals and aggregate coverage',async()=>{
 const c=fake('mail'),first=await run(c,['mail']);
 await assert.rejects(run(c,['organizations',...write(first)]));
 for(const category of Object.keys(counts)){
   const p=await run(c,[category]);await run(c,[category,...write(p)]);
 }
 const n=Object.values(counts).reduce((x,y)=>x+y);
 assert.deepEqual((await run(c,['mail'])).coverage,{total:773,phone:575,email:346+n,both:264+n,neither:116});
});
