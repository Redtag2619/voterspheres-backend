import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {options,template,validateDecision,evaluate,report,readReview,writePrivate,RECONCILIATION,buildQueue} from '../scripts/contact-enrichment/review5c3.mjs';
import {loadPins} from '../scripts/contact-enrichment/reconciliation5c2.mjs';
const day='2026-12-23';
const entries=[
 {candidate_sha256:'a'.repeat(64),id:1,external_id:'fixture:a',name:'Synthetic A',category:'businesses',batch:'businesses-01',field:'phone',value:'202-555-0100',source_url:'https://example.com/contact',checked_on:day,published_text:'202-555-0100',organization_contact:true,source_url_pattern:'other',review_cues:['manual_context_check_required']},
 {candidate_sha256:'b'.repeat(64),id:1,external_id:'fixture:a',name:'Synthetic A',category:'businesses',batch:'businesses-01',field:'email',value:'info@example.com',source_url:'https://example.com/privacy',checked_on:day,published_text:'info@example.com',organization_contact:true,source_url_pattern:'policy_or_terms',review_cues:['policy_or_terms_page']},
 {candidate_sha256:'c'.repeat(64),id:2,external_id:'fixture:b',name:'Synthetic B',category:'consultants',batch:'consultants-01',field:'email',value:'hello@example.net',source_url:'https://example.net/contact',checked_on:day,published_text:'hello@example.net',organization_contact:true,source_url_pattern:'other',review_cues:['manual_context_check_required']}
];
const initial=()=>template(entries);
function approved(){
 return {status:'approved',purpose:'general_organization',reviewed_on:day,source_reviewed:true,entity_confirmed:true,exact_value_confirmed:true,organization_contact_confirmed:true,reason:'Synthetic fixture attestation only.'};
}
function deferred(){
 return {status:'deferred',purpose:'unknown',reviewed_on:day,source_reviewed:false,entity_confirmed:false,exact_value_confirmed:false,organization_contact_confirmed:false,reason:'Synthetic fixture requires additional review.'};
}
function edit(){const r=initial();r.reviewer='fixture-reviewer';return r;}
test('default worksheet is pending and cannot export a manifest',()=>{
 const r=evaluate(entries,null,day);assert.equal(r.counts.pending,3);assert.equal(r.complete,false);assert.equal(r.manifest,null);assert.equal(r.projected_coverage_if_later_applied.neither,116);
});
test('approval must explicitly establish general organizational purpose and all attestations',()=>{
 for(const key of ['source_reviewed','entity_confirmed','exact_value_confirmed','organization_contact_confirmed']){
  assert.throws(()=>validateDecision({...approved(),[key]:false},entries[0],day));
 }
 for(const purpose of ['unknown','privacy_or_legal','customer_support','press_or_media','hiring','other_specialized']){
  assert.throws(()=>validateDecision({...approved(),purpose},entries[0],day),/purpose/);
 }
});
test('policy URL is a cue, not automatic approval or rejection',()=>{
 const r=edit();r.entries[1].decision=approved();const x=evaluate(entries,r,day);
 assert.equal(x.counts.approved,1);assert.equal(x.complete,false);assert.equal(x.approved_email,1);
});
test('dispositions require named reviewer, reason and valid date',()=>{
 const r=initial();r.entries[0].decision=approved();assert.throws(()=>evaluate(entries,r,day),/reviewer/);
 for(const patch of [{reason:null},{reason:' '},{reviewed_on:'2026-12-24'},{reviewed_on:'2026-12-22'},{reviewed_on:'2026-02-30'}]){
  assert.throws(()=>validateDecision({...approved(),...patch},entries[0],day));
 }
});
test('pending cannot silently record review; partial source review cannot claim confirmation',()=>{
 const r=initial();r.entries[0].decision.reason='Unfinished';assert.throws(()=>evaluate(entries,r,day),/Pending/);
 assert.throws(()=>validateDecision({...deferred(),exact_value_confirmed:true},entries[0],day),/without reviewing/);
});
test('review rejects changed or unbound candidate data',()=>{
 for(const key of ['value','source_url','published_text','name','field','candidate_sha256']){
  const r=edit();r.entries[0][key]='tampered';assert.throws(()=>evaluate(entries,r,day),/modified/);
 }
 for(const key of ['inventory_sha256','reconciliation_sha256','review_queue_sha256']){
  const r=edit();r[key]='tampered';assert.throws(()=>evaluate(entries,r,day),/pinned queue/);
 }
});
test('review rejects missing, duplicate, reordered, or extra entries',()=>{
 for(const modify of [r=>r.entries.pop(),r=>r.entries.push(r.entries[0]),r=>r.entries.reverse(),r=>r.entries[1]=r.entries[0]]){
  const r=edit();modify(r);assert.throws(()=>evaluate(entries,r,day));
 }
});
test('unknown decision fields and statuses stop processing',()=>{
 assert.throws(()=>validateDecision({...approved(),extra:true},entries[0],day),/structure/);
 assert.throws(()=>validateDecision({...approved(),status:'auto_approved'},entries[0],day),/status/);
});
test('approved coverage counts vendors once and both only when both fields approved',()=>{
 const r=edit();r.entries[0].decision=approved();r.entries[1].decision=approved();r.entries[2].decision=deferred();
 const result=evaluate(entries,r,day);assert.equal(result.complete,true);assert.equal(result.approved_vendors,1);assert.equal(result.approved_both,1);
 assert.equal(result.projected_coverage_if_later_applied.neither,115);assert.equal(result.projected_coverage_if_later_applied.both,494);
 assert.equal(result.projected_coverage_if_later_applied.phone,802);assert.equal(result.projected_coverage_if_later_applied.email,577);
});
test('manifest is deterministic, checksum protected and not authorized to write',()=>{
 const r=edit();r.entries[0].decision=approved();r.entries[1].decision={...deferred(),status:'rejected'};r.entries[2].decision=deferred();
 const result=evaluate(entries,r,day);const m=result.manifest;
 assert.match(m.approval_manifest_sha256,/^[a-f0-9]{64}$/);assert.equal(m.authorized_to_write,false);assert.equal(m.reconciliation_sha256,RECONCILIATION);
 assert.equal(evaluate(entries,structuredClone(r),day).manifest.approval_manifest_sha256,m.approval_manifest_sha256);
 r.entries[0].decision.reason+=' corrected.';assert.notEqual(evaluate(entries,r,day).manifest.approval_manifest_sha256,m.approval_manifest_sha256);
 assert.ok(!JSON.stringify(m).includes('info@example.com'));
});
test('all deferred is a complete disposition without coverage changes',()=>{
 const r=edit();for(const e of r.entries)e.decision=deferred();
 const result=evaluate(entries,r,day);assert.equal(result.complete,true);assert.equal(result.counts.approved,0);assert.equal(result.projected_coverage_if_later_applied.neither,116);
});
test('report does not disclose contact values or misrepresent offline checking as live',()=>{
 const r=report(entries,evaluate(entries,null,day));assert.equal(r.live_baseline_revalidated,false);assert.equal(r.authorized_to_write,false);assert.equal(r.fields_written,0);
 assert.equal(r.contact_delivery_verified,false);assert.equal(r.evidence_externally_verified,false);assert.ok(!JSON.stringify(r).includes('info@example.com'));
 assert.equal(r.source_url_pattern_counts.policy_or_terms,1);
});
test('flags deny apply/force and require evidence and completed review for export',()=>{
 for(const a of [[],['--apply'],['--evidence-dir=x','--apply'],['--evidence-dir=x','--force'],['--evidence-dir=x','--manifest-out=y'],['--evidence-dir=x','--review=x','--template-out=y'],['--evidence-dir=x','--review=x','--manifest-out=x'],['--evidence-dir=x','--evidence-dir=y']])assert.throws(()=>options(a));
 assert.equal(options(['--evidence-dir=x','--live']).live,true);
});
test('private local output is exclusive; input symlinks and oversized files are rejected',()=>{
 const d=fs.mkdtempSync(join(tmpdir(),'vs-5c3-'));
 try{
  const p=join(d,'review.json');writePrivate(p,initial());assert.deepEqual(readReview(p),initial());assert.throws(()=>writePrivate(p,{}),/EEXIST/);
  if(process.platform!=='win32'){
   assert.equal(fs.statSync(p).mode&0o077,0);const s=join(d,'link');fs.symlinkSync(p,s);assert.throws(()=>readReview(s),/regular/);
  }
  fs.writeFileSync(join(d,'large'),Buffer.alloc(512*1024+1));assert.throws(()=>readReview(join(d,'large')),/regular/);
 }finally{fs.rmSync(d,{recursive:true,force:true});}
});
test('production pin and absent evidence fail closed',()=>{
 const pins=loadPins();assert.equal(pins.batches.length,17);assert.throws(()=>buildQueue(new Map(),pins,{items:[]}),/inputs/);
});
