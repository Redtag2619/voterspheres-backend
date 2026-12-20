import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {createHash} from 'node:crypto';
import {validateSourcedVendorManifest,sourcedVendorImportPlan,runSourcedVendorImport} from '../services/sourcedVendorImport.js';
const complete=JSON.parse(fs.readFileSync(new URL('../data/sourcedVendorImport.json',import.meta.url)));
const m={...complete,profiles:complete.profiles.slice(0,105)},batch=m.profiles.slice(97,105),rows=n=>m.profiles.slice(0,n).map((p,i)=>({...p,id:i+3,source:m.source}));
test('batch4 validates105 profiles and preserves all97 earlier values',()=>{validateSourcedVendorManifest(m);assert.equal(m.profiles.length,105);assert.equal(createHash('sha256').update(JSON.stringify(m.profiles.slice(0,97))).digest('hex'),'8b881b39bbb481fccc0dcd9c64a6892b287626f584dc32d6465d86c1c86ee507');assert.equal(batch.length,8);assert.ok(batch.every(p=>p.entity_type==='website_identified_organization'&&!p.committee_id&&p.identity_basis==='official_organization_website'));});
test('preview proposes8 with97 preserved and repeat preserves105',()=>{const p=sourcedVendorImportPlan(m,rows(97));assert.equal(p.inserts,8);assert.equal(p.preserved,97);assert.equal(p.conflicts,0);const q=sourcedVendorImportPlan(m,rows(105));assert.equal(q.inserts,0);assert.equal(q.preserved,105);assert.equal(q.conflicts,0);});
test('published general contacts exclude press, privacy, helplines and affiliated PAC identities',()=>{assert.equal(batch.filter(p=>p.email).length,1);assert.equal(batch.find(p=>p.name==='GIFFORDS').email,'info@giffords.org');assert.equal(batch.filter(p=>p.phone).length,4);assert.deepEqual(batch.filter(p=>p.phone).map(p=>p.phone),['202-449-6740','202-772-5600','202-370-8100','202-785-8683']);assert.ok(batch.every(p=>p.fec_identity_status==='not_linked'));});
function sized(n){return {...m,profiles:Array.from({length:n},(_,i)=>({...batch[0],name:`Organization ${i}`,external_id:`directory:organization:organization${i}.org`,website:`https://organization${i}.org/`,source_url:`https://organization${i}.org/`,identity_source_url:`https://organization${i}.org/`,phone:null,field_sources:{website:`https://organization${i}.org/`}}))};}
test('reviewed profile budget accepts 501 and 1000 unique profiles and rejects 1001 before connecting',async()=>{assert.equal(validateSourcedVendorManifest(sized(1000)).profiles.length,1000);assert.equal(validateSourcedVendorManifest(sized(501)).profiles.length,501);let connections=0;await assert.rejects(runSourcedVendorImport({connect:async()=>{connections++;}},sized(1001)),/Invalid import manifest/);assert.equal(connections,0);const conflict=sized(1000);conflict.profiles[999].website=conflict.profiles[0].website;assert.throws(()=>validateSourcedVendorManifest(conflict));});
test('same names and domains conflict rather than merge profiles',()=>{for(const p of batch){const one={...m,profiles:[p]};assert.equal(sourcedVendorImportPlan(one,[{id:900,vendor_name:p.name}]).conflicts,1);assert.equal(sourcedVendorImportPlan(one,[{id:900,website:p.website}]).conflicts,1);}});

test('1000 profiles can be planned without writes and rerun without duplicate inserts',()=>{
 const data=sized(1000);
 const first=sourcedVendorImportPlan(data,[]);
 assert.equal(first.inserts,1000);
 const existing=data.profiles.map((p,i)=>({...p,id:i+1,source:data.source}));
 const next=sourcedVendorImportPlan(data,existing);
 assert.equal(next.inserts,0);
 assert.equal(next.preserved,1000);
 assert.equal(next.conflicts,0);
});
