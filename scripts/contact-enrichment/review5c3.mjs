/** Phase 5C.3: manual directory-source review. No database mutations or outreach. */
import {createHash} from 'node:crypto';
import {lstatSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {repositoryDependencies} from './coverage5b.mjs';
import {PRODUCTION} from './priority5c1.mjs';
import {loadPins,loadEvidence,run as reconcileLive} from './reconciliation5c2.mjs';

export const RECONCILIATION='86c539f9596e7686e37e87689e43767f7ba5885e7ae5b23dfbe098ab0acbf28f';
const sha=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const equal=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
class Stop extends Error{}
const check=(condition,message)=>{if(!condition)throw new Stop(message);};
const exact=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
const clean=(v,max)=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v);
const validDate=(s)=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&!Number.isNaN(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const PURPOSE=['unknown','general_organization','customer_support','privacy_or_legal','press_or_media','hiring','other_specialized'];
const STATUS=['pending','approved','rejected','deferred'];
const blankDecision=()=>({status:'pending',purpose:'unknown',reviewed_on:null,source_reviewed:false,entity_confirmed:false,exact_value_confirmed:false,organization_contact_confirmed:false,reason:null});
const DECISION_KEYS=Object.keys(blankDecision());
const CURRENT=Object.freeze({total:1000,phone:801,email:576,both:493,neither:116});
const queueHash=entries=>sha(['phase5c3-review-queue-v1',PRODUCTION.inventory_sha256,RECONCILIATION,entries.map(e=>e.candidate_sha256)]);

export function options(args){
 const o={directory:null,review:null,templateOut:null,manifestOut:null,live:false},seen=new Set();
 for(const arg of args){
  const [flag]=arg.split('=');
  check(!seen.has(flag),'Duplicate option: '+flag);seen.add(flag);
  if(arg==='--live'){o.live=true;continue;}
  const key={'--evidence-dir':'directory','--review':'review','--template-out':'templateOut','--manifest-out':'manifestOut'}[flag];
  check(key&&arg.startsWith(flag+'=')&&arg.length>flag.length+1,'Unsupported or empty option. No database write mode.');
  o[key]=arg.slice(flag.length+1);
 }
 check(o.directory,'Specify --evidence-dir=PATH.');
 check(!(o.review&&o.templateOut),'Choose review validation or template creation.');
 check(!o.manifestOut||o.review,'A completed --review file is required for --manifest-out.');
 if(o.review&&o.manifestOut)check(resolve(o.review)!==resolve(o.manifestOut),'Output must not replace the review file.');
 return o;
}
function cue(field,f){
 const path=new URL(f.source_url).pathname.toLowerCase();
 const policy=/(privacy|terms)/.test(path);
 const text=(path+' '+f.published_text).toLowerCase();
 const cues=[];
 if(policy)cues.push('policy_or_terms_page');
 if(/\b(privacy|terms|policy|legal|data protection)\b/.test(text))cues.push('possible_policy_or_legal_context');
 if(/\b(support|customer service|help desk)\b/.test(text))cues.push('possible_customer_support_context');
 if(/\b(hiring|careers?|jobs?|employment|job.description)\b/.test(text))cues.push('possible_hiring_context');
 if(/\b(press|media|press-kit)\b/.test(text))cues.push('possible_press_context');
 if(field==='email'&&f.value.split('@').at(-1).toLowerCase()!==new URL(f.source_url).hostname.toLowerCase().replace(/^www\./,''))cues.push('email_domain_differs_from_source_host');
 if(!cues.length)cues.push('manual_context_check_required');
 return {source_url_pattern:policy?'policy_or_terms':'other',review_cues:cues};
}
// Only call with evidence already validated by loadEvidence against hard-pinned 5C.2 pins.
export function buildQueue(bundle,pins,deps){
 check(pins.inventory_sha256===PRODUCTION.inventory_sha256&&bundle.size===17&&pins.batches.length===17,'Unexpected 5C.2 inputs.');
 const names=new Map(deps.items.map(({profile:p,category})=>[p.external_id,{name:p.name,category}]));
 const entries=[],ids=new Set(),fields=new Set();
 let records=0;
 for(const p of pins.batches){
  const e=bundle.get(p.batch);
  check(e&&sha(e)===p.evidence_sha256&&e.queue_sha256===p.queue_sha256&&e.records.length===p.records,'Evidence pin mismatch: '+p.batch);
  for(const r of e.records){
   records++;check(!ids.has(r.external_id),'Duplicate evidence identity.');ids.add(r.external_id);
   const identity=names.get(r.external_id);
   check(identity&&identity.category===p.batch.slice(0,-3),'Missing or mismatched manifest identity.');
   for(const field of ['phone','email']){
    const f=r[field];
    if(f.status!=='found')continue;
    const identityKey=JSON.stringify([r.id,r.external_id,field]);
    check(!fields.has(identityKey),'Duplicate candidate.');fields.add(identityKey);
    const evidence={batch:p.batch,id:r.id,external_id:r.external_id,name:identity.name,category:identity.category,field,
      value:f.value,source_url:f.source_url,checked_on:f.checked_on,published_text:f.published_text,organization_contact:f.organization_contact,...cue(field,f)};
    entries.push({candidate_sha256:sha(['phase5c3-candidate-v1',PRODUCTION.inventory_sha256,RECONCILIATION,p.evidence_sha256,p.proposal_sha256,evidence]),...evidence});
   }
  }
 }
 check(records===116&&entries.length===67&&new Set(entries.map(e=>e.external_id)).size===54&&entries.filter(e=>e.field==='phone').length===19&&entries.filter(e=>e.source_url_pattern==='policy_or_terms').length===31,'Reviewed production totals differ.');
 return entries;
}
export function template(entries){
 return {version:1,phase:'5C.3',inventory_sha256:PRODUCTION.inventory_sha256,reconciliation_sha256:RECONCILIATION,review_queue_sha256:queueHash(entries),
   reviewer:null,entries:entries.map(e=>({...e,decision:blankDecision()}))};
}
export function validateDecision(d,e,now){
 check(exact(d,DECISION_KEYS),'Invalid decision structure: '+e.candidate_sha256);
 check(STATUS.includes(d.status)&&PURPOSE.includes(d.purpose),'Unrecognized review status or purpose.');
 for(const k of ['source_reviewed','entity_confirmed','exact_value_confirmed','organization_contact_confirmed'])check(typeof d[k]==='boolean','Review attestations must be booleans.');
 if(d.status==='pending'){
   check(equal(d,blankDecision()),'Pending entries must use the untouched decision; use deferred for partial review.');return;
 }
 check(clean(d.reason,500),'A disposition reason is required.');
 check(validDate(d.reviewed_on)&&d.reviewed_on>=e.checked_on&&d.reviewed_on<=now,'Invalid or out-of-window review date.');
 check(d.source_reviewed||!d.entity_confirmed&&!d.exact_value_confirmed&&!d.organization_contact_confirmed,'Cannot confirm source facts without reviewing the source.');
 if(d.status==='approved'){
  check(d.purpose==='general_organization','Specialized or unknown contact purpose cannot be approved for the general directory.');
  check(d.source_reviewed&&d.entity_confirmed&&d.exact_value_confirmed&&d.organization_contact_confirmed,'Approval requires all four explicit manual source attestations.');
 }
}
export function evaluate(entries,review=null,now=new Date().toISOString().slice(0,10)){
 const expected=template(entries),input=review??expected;
 check(validDate(now),'Invalid review clock.');
 check(exact(input,Object.keys(expected))&&input.version===1&&input.phase==='5C.3'&&input.inventory_sha256===expected.inventory_sha256&&input.reconciliation_sha256===expected.reconciliation_sha256&&input.review_queue_sha256===expected.review_queue_sha256,'Review file does not match the pinned queue.');
 check(Array.isArray(input.entries)&&input.entries.length===entries.length,'Every candidate must appear exactly once.');
 check(input.reviewer===null||clean(input.reviewer,120),'Invalid reviewer name or identifier.');
 const counts={pending:0,approved:0,rejected:0,deferred:0},by_category={},approvedByVendor=new Map(),decisions=[];
 for(let i=0;i<entries.length;i++){
  const e=entries[i],item=input.entries[i];
  check(item&&typeof item==='object'&&!Array.isArray(item),'Invalid review entry.');
  const {decision,...immutable}=item;
  check(equal(immutable,e),'Candidate was modified, duplicated or reordered: '+e.candidate_sha256);
  validateDecision(decision,e,now);
  counts[decision.status]++;
  by_category[e.category]??={pending:0,approved:0,rejected:0,deferred:0};
  by_category[e.category][decision.status]++;
  if(decision.status==='approved'){
   const f=approvedByVendor.get(e.external_id)??new Set();f.add(e.field);approvedByVendor.set(e.external_id,f);
  }
  decisions.push({candidate_sha256:e.candidate_sha256,id:e.id,external_id:e.external_id,field:e.field,decision:canonical(decision)});
 }
 if(counts.pending!==entries.length)check(clean(input.reviewer,120),'A reviewer identifier is required for any recorded disposition.');
 let phone=0,email=0,both=0;
 for(const f of approvedByVendor.values()){if(f.has('phone'))phone++;if(f.has('email'))email++;if(f.size===2)both++;}
 const p={total:CURRENT.total,phone:CURRENT.phone+phone,email:CURRENT.email+email,both:CURRENT.both+both,neither:CURRENT.neither-approvedByVendor.size};
 p.phone_only=p.phone-p.both;p.email_only=p.email-p.both;p.at_least_one=p.total-p.neither;p.missing_phone=p.total-p.phone;p.missing_email=p.total-p.email;p.incomplete=p.total-p.both;
 check(p.total===p.both+p.phone_only+p.email_only+p.neither&&Object.values(p).every(x=>Number.isInteger(x)&&x>=0),'Coverage projection failed.');
 const manifest={version:1,phase:'5C.3',scope:'general_directory_review_only',inventory_sha256:expected.inventory_sha256,reconciliation_sha256:RECONCILIATION,review_queue_sha256:expected.review_queue_sha256,
  reviewer:input.reviewer,decisions,authorized_to_write:false,evidence_externally_verified:false,contact_delivery_verified:false};
 const complete=counts.pending===0&&clean(input.reviewer,120);
 return {counts,by_category,approved_phone:phone,approved_email:email,approved_both:both,approved_vendors:approvedByVendor.size,
  projected_coverage_if_later_applied:p,complete,manifest:complete?{...manifest,approval_manifest_sha256:sha(canonical(manifest))}:null};
}
export function report(entries,result,live=false){
 const patterns={policy_or_terms:0,other:0},cues={};
 for(const e of entries){patterns[e.source_url_pattern]++;for(const c of e.review_cues)cues[c]=(cues[c]??0)+1;}
 return {ok:true,phase:'5C.3',mode:live?'read only; live baseline revalidated':'offline review; no database connection',
  status:result.complete?'manual_dispositions_complete_not_authorized_to_write':'manual_source_review_required',
  inventory_sha256:PRODUCTION.inventory_sha256,reconciliation_sha256:RECONCILIATION,review_queue_sha256:queueHash(entries),
  prior_production_reconciliation_pinned:true,live_baseline_revalidated:live,resources_at_reviewed_baseline:1000,proposed_vendors:54,proposed_fields:entries.length,
  source_url_pattern_counts:patterns,review_cue_counts:cues,decision_counts:result.counts,by_category:result.by_category,
  approved_phone:result.approved_phone,approved_email:result.approved_email,approved_both:result.approved_both,approved_vendors:result.approved_vendors,
  current_coverage_at_reviewed_baseline:CURRENT,projected_coverage_if_later_applied:result.projected_coverage_if_later_applied,
  manual_dispositions_complete:result.complete,approval_manifest_sha256:result.manifest?.approval_manifest_sha256??null,
  approval_is_manual_attestation_only:true,authorized_to_write:false,fields_written:0,existing_records_changed:0,opportunities_changed:0,fec_records_changed:0,
  external_requests:0,evidence_externally_verified:false,contact_delivery_verified:false,outreach_authorized:false};
}
export function readReview(file){
 const st=lstatSync(file);check(st.isFile()&&!st.isSymbolicLink()&&st.size<=512*1024,'Review must be a regular JSON file under 512 KiB.');
 const b=readFileSync(file);check(b.length<=512*1024,'Review exceeds size bound.');
 try{return JSON.parse(b.toString('utf8').replace(/^\uFEFF/,''));}catch{throw new Stop('Invalid review JSON.');}
}
export function writePrivate(file,obj){
 const parent=lstatSync(dirname(resolve(file)));check(parent.isDirectory()&&!parent.isSymbolicLink(),'Output parent must be a regular existing directory.');
 writeFileSync(file,JSON.stringify(obj,null,2)+'\n',{flag:'wx',mode:0o600});
}
async function main(){
 const args=process.argv.slice(2);
 if(args.length===1&&args[0]==='--help'){
  console.log('Phase 5C.3: node scripts/contact-enrichment/review5c3.mjs --evidence-dir=PATH [--live] [--template-out=NEW_JSON | --review=JSON [--manifest-out=NEW_JSON]]');return;
 }
 const o=options(args),pins=loadPins(),bundle=loadEvidence(o.directory,pins),deps=repositoryDependencies();
 const entries=buildQueue(bundle,pins,deps),result=evaluate(entries,o.review?readReview(o.review):null);
 check(!o.manifestOut||result.complete,'All candidates must have a non-pending disposition before export.');
 if(o.live){
  const db=await import('../../db/pool.js'),pool=db.pool??db.default?.pool??db.default;
  let client;
  try{client=await pool.connect();const r=await reconcileLive(client,deps,bundle,pins);check(r.reconciliation_sha256===RECONCILIATION&&r.baseline_verified,'Live reconciliation does not match the production pin.');}
  finally{try{client?.release(true);}finally{await pool.end();}}
 }
 if(o.templateOut)writePrivate(o.templateOut,template(entries));
 if(o.manifestOut)writePrivate(o.manifestOut,result.manifest);
 console.log(JSON.stringify({...report(entries,result,o.live),template_written:!!o.templateOut,manifest_written:!!o.manifestOut,database_connections:o.live?1:0},null,2));
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
 main().catch(e=>{console.error(['Stop','AuditStop'].includes(e.constructor?.name)?e.message:'Phase 5C.3 stopped. Code '+(/^[A-Z0-9_]+$/.test(e.code??'')?e.code:'unknown'));process.exitCode=1;});
