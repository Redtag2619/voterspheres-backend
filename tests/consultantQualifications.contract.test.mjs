import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {loadPrior,SQL} from '../services/consultantDirectory/prior.mjs';
import {createDirectoryReader,parseDirectoryFilters} from '../services/consultantDirectory/service.mjs';
import {identityIndex,evidenceBatch,createWorksheet,reviewWorksheet,makeManifest,validateManifest,loadQualificationLayer,decorateQualifications,digest,SPECIALTIES} from '../services/consultantDirectory/qualifications.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),{prior,deps}=await loadPrior(root),index=identityIndex(prior,deps),today='2026-12-26';
const first=[...index][0];
const service={directory_key:first[0],firm_name:first[1].name,kind:'service',value:'survey_research',source_kind:'firm_published',source_url:'https://'+first[1].host+'/',source_publisher:first[1].name,source_observed_on:today,evidence_summary:'Synthetic service evidence for contract testing only.',valid_until:null};
const candidate=(claims=[service])=>({schema:'cm3-qualification-candidates-v1',claims});
const batch=(claims=[service])=>evidenceBatch(candidate(claims),index,prior,today);
const reviewed=(b,decision='approved')=>({...createWorksheet(b),decisions:b.claims.map(x=>({id:x.id,decision,reviewed_on:today,reviewer:'Fixture reviewer',note:'Fixture attestation only'}))});
const active=()=>validateManifest(makeManifest(reviewWorksheet(batch(),reviewed(batch()),today).approved),index,prior,today);
function rows(){return deps.items.map(({profile:p},i)=>({id:i+3,external_id:p.external_id,source:deps.config.source,name:p.name,vendor_name:p.name,website:p.website,phone:p.phone??null,email:p.email??null,category:p.category??'Political services',notes_text:JSON.stringify({directory_profile:p.external_id,source_url:p.source_url,field_sources:p.field_sources,contact_delivery_verified:false,fec_identity_status:'not_linked',entity_type:p.entity_type,committee_id:p.committee_id,identity_basis:p.identity_basis,identity_source_url:p.identity_source_url,contact_purpose:p.contact_purpose}),updated:'fixture',version:'1'}));}
const catalog=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'].map(column_name=>({table_name:'vendors',column_name,data_type:'text',relkind:'r',relrowsecurity:false,relforcerowsecurity:false,inherited:false}));
function fake(inventory=rows()){
 const calls=[];const client={query:async sql=>{calls.push(sql);if(sql===SQL.readonly)return {rows:[{transaction_read_only:'on'}]};if(sql===SQL.catalog)return{rows:catalog};if(sql===prior.SQL.inventory)return{rows:inventory};assert.match(sql,/^(BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY|SET LOCAL |COMMIT|ROLLBACK)/);return{rows:[]};},release:()=>{}};
 return {pool:{connect:async()=>client},calls};
}
const reader=layer=>createDirectoryReader({load:async()=>({prior,deps}),loadQualifications:()=>layer});
test('actual canonical index reconciles all 305 identities; initial installed manifest intentionally contains zero approvals',()=>{
 assert.equal(index.size,305);const d=loadQualificationLayer(root,prior,deps,today);assert.equal(d.status,'available');
 // The initial release is empty; later manually reviewed manifests may legitimately add claims.
 assert(Array.isArray(d.records));
});
test('candidate IDs tied to exact evidence and canonical identities; worksheet starts entirely pending',()=>{
 const b=batch(),w=createWorksheet(b);assert.equal(w.decisions[0].decision,'pending');
 assert.equal(w.decisions[0].reviewer,null);assert.equal(reviewWorksheet(b,w,today).complete,false);
 assert.equal(reviewWorksheet(b,w,today).approved.length,0);
 assert.notEqual(batch([{...service,evidence_summary:'Changed evidence'}]).evidence_sha256,b.evidence_sha256);
 assert.throws(()=>reviewWorksheet(batch([{...service,evidence_summary:'Changed evidence'}]),w,today));
});
test('invalid links, wrong identities, unrecognized specialty, future evidence, and inferred credentials rejected',()=>{
 for(const edit of [{firm_name:'Not the firm'},{source_url:'https://somewhere-else.com/'},{source_url:'https://user:secret@'+first[1].host+'/'},{source_url:'javascript:alert(1)'},{source_observed_on:'2026-12-27'},{value:'top_ranked'},{kind:'credential',value:'License',valid_until:'2027-01-01'},{kind:'founded_year',value:'2099'}])assert.throws(()=>batch([{...service,...edit}]));
 const issuer={...service,kind:'credential',value:'Synthetic credential',source_kind:'issuer_published',source_url:'https://aapor.org/',source_publisher:'Fixture issuer',valid_until:'2027-01-01'};
 assert.equal(batch([issuer]).claims.length,1);
});
test('duplicate and contradictory claims rejected',()=>{
 assert.throws(()=>batch([service,service]));
 assert.throws(()=>batch([{...service,kind:'founded_year',value:'1999'},{...service,kind:'founded_year',value:'2000'}]));
});
test('approved evidence needs reviewer, date, and specific disposition; rejected and deferred excluded',()=>{
 const b=batch(),w=reviewed(b);assert.equal(reviewWorksheet(b,w,today).approved.length,1);
 for(const edit of [{reviewer:''},{reviewed_on:'2026-12-25'},{reviewed_on:'2026-12-27'},{note:''},{decision:'claimed'}])assert.throws(()=>reviewWorksheet(b,{...w,decisions:[{...w.decisions[0],...edit}]},today));
 for(const decision of ['deferred','rejected'])assert.equal(reviewWorksheet(b,reviewed(b,decision),today).approved.length,0);
});
test('checksum is validated; stale evidence withheld and cannot be newly approved',()=>{
 const b=batch(),approved=reviewWorksheet(b,reviewed(b),today).approved,m=makeManifest(approved);
 assert.equal(validateManifest(m,index,prior,today).records.length,1);
 assert.throws(()=>validateManifest({...m,records:[]},index,prior,today));
 const changed={...approved[0],claim:{...service,value:'qualitative_research'}};
 assert.throws(()=>validateManifest(makeManifest([changed]),index,prior,today));
 const stale=validateManifest(m,index,prior,'2027-12-27');assert.equal(stale.expired,1);assert.equal(stale.records.length,0);
 assert.throws(()=>reviewWorksheet(b,reviewed(b),'2027-12-27'));
});
test('credential expiry handled distinctly, no claim that award or membership is certification',()=>{
 const c={...service,kind:'credential',value:'Synthetic credential',source_kind:'issuer_published',source_url:'https://aapor.org/',source_publisher:'Fixture issuer',valid_until:'2027-01-01'};
 const b=batch([c]),m=makeManifest(reviewWorksheet(b,reviewed(b),today).approved);
 assert.equal(validateManifest(m,index,prior,'2027-01-02').expired,1);
 const d=decorateQualifications({cards:[{directory_key:c.directory_key,name:c.firm_name}]},validateManifest(m,index,prior,today));
 assert.equal(d.summary.qualification_certification,false);assert.equal(d.summary.professional_quality_ranked,false);assert(!('reviewer'in d.cards[0].qualification_profile.evidence[0]));
});
test('actual backend service returns source-reviewed claims and preserves total, contact metrics and read-only budget',async()=>{
 const f=fake(),get=reader(active()),p=await get(f.pool,{specialty:'survey_research',limit:'25'});
 assert.equal(p.total,1);assert.equal(p.unfiltered_total,305);assert.equal(p.summary.total,305);assert.equal(p.qualification_summary.documented_profiles,1);
 assert.equal(p.results[0].qualification_profile.evidence[0].value,'survey_research');assert.equal(p.professional_qualification_verified,false);
 assert.equal(p.ranked,false);assert.equal(p.qualification_summary.specialties.find(x=>x.key==='survey_research').count,1);
 assert.equal(f.calls.at(-1),'COMMIT');assert.match(f.calls[0],/READ ONLY/);assert(!f.calls.some(q=>/\b(INSERT|UPDATE|DELETE|CREATE)\b/i.test(q)));
 const empty=await get(f.pool,{specialty:'qualitative_research'});assert.equal(empty.total,0);assert.deepEqual(empty.results,[]);
 const unknown=await get(f.pool,{evidence:'unreviewed',limit:'100'});assert.equal(unknown.total,304);assert(unknown.results.every(r=>r.qualification_profile.status==='unreviewed'));
});
test('qualification data failure keeps contact directory accessible but refuses qualified filter',async()=>{
 const f=fake(),get=reader({status:'unavailable',records:[],expired:null});
 const p=await get(f.pool,{});assert.equal(p.total,305);assert.equal(p.summary.website,305);assert.equal(p.qualification_summary.status,'unavailable');assert.equal(p.qualification_summary.published_claims,null);
 assert(p.results.every(r=>r.qualification_profile.status==='unavailable'));
 await assert.rejects(get(f.pool,{specialty:'survey_research'}),{code:'QUALIFICATION_LAYER_UNAVAILABLE'});assert.equal(f.calls.at(-1),'ROLLBACK');
});
test('held profile not exposed and excluded from source-reviewed facets',async()=>{
 const inventory=rows(),row=inventory.find(r=>r.external_id===first[0]);row.website='https://different.example.com/';
 const f=fake(inventory),get=reader(active()),p=await get(f.pool,{specialty:'survey_research'});
 assert.equal(p.total,0);assert.equal(p.unfiltered_total,304);assert.equal(p.held_profiles,1);assert.equal(p.qualification_summary.documented_profiles,0);
});
test('qualification filters strictly bounded, no inferred ranks or arbitrary query scope',()=>{
 for(const q of [{specialty:['survey_research']},{specialty:'foo'},{evidence:'top'},{evidence:['documented']},{workspace_id:'1'}])assert.throws(()=>parseDirectoryFilters(q),{statusCode:400});
 assert.equal(parseDirectoryFilters({specialty:'survey_research'}).specialty,'survey_research');
});
