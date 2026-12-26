// CM.3: reviewed, bounded evidence metadata. No ranking, procurement recommendation,
// identity merge, provider fetch, or database write. File checksum is not authentication.
import fs from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {manifestSeed} from './canonical.mjs';
export const QUALIFICATION_SCHEMA='cm3-reviewed-qualification-evidence-v1';
export const EVIDENCE_SCHEMA='cm3-qualification-candidates-v1';
export const WORKSHEET_SCHEMA='cm3-qualification-worksheet-v1';
export const SPECIALTIES=Object.freeze({
 survey_research:'Survey and public opinion research',
 qualitative_research:'Qualitative research',
 research_methodology:'Research methodology',
 data_analysis:'Data analysis and reporting',
 communications:'Communications and public relations',
 public_affairs:'Public affairs',
 creative_production:'Creative and media production',
 digital_services:'Digital services',
 administration_compliance:'Administration and compliance',
 project_management:'Project management',
 direct_mail:'Direct mail and print',
 fundraising_administration:'Fundraising administration'
});
const TYPES=new Set(['service','founded_year','award','membership','credential','publication']);
const SOURCE_KINDS=new Set(['firm_published','issuer_published']);
const DAY=86400000,MAX_AGE_DAYS=365,MAX_CLAIMS=5000,MAX_PER_FIRM=30;
const fail=code=>{throw Object.assign(new Error(code),{code});};
const check=(value,code)=>{if(!value)fail(code);};
const record=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const exact=(x,keys)=>record(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const clean=(x,max)=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=max&&!/[\u0000-\u001f\u007f<>]/.test(x);
const day=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const host=x=>new URL(x).hostname.toLowerCase().replace(/^www\./,'');
const stable=x=>Array.isArray(x)?x.map(stable):record(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
export const digest=x=>createHash('sha256').update(JSON.stringify(stable(x))).digest('hex');
export const todayUtc=()=>new Date().toISOString().slice(0,10);
const claimFields=['directory_key','firm_name','kind','value','source_kind','source_url','source_publisher','source_observed_on','evidence_summary','valid_until'];
const reviewFields=['id','decision','reviewed_on','reviewer','note'];
const approvedFields=['id','claim','reviewed_on','reviewer'];
export function identityIndex(prior,deps){
 return new Map(manifestSeed(deps,prior).map(x=>[x.external_id,{name:x.name,host:x.host,website:x.website}]));
}
export function validateClaim(claim,index,prior,today=todayUtc()){
 check(day(today)&&exact(claim,claimFields),'QUALIFICATION_CLAIM_SHAPE');
 const firm=index.get(claim.directory_key);
 check(firm&&claim.firm_name===firm.name,'QUALIFICATION_IDENTITY_MISMATCH');
 check(TYPES.has(claim.kind)&&SOURCE_KINDS.has(claim.source_kind)&&clean(claim.value,160)&&clean(claim.source_publisher,100)&&clean(claim.evidence_summary,400),'QUALIFICATION_CLAIM_INVALID');
 const safe=prior.publicStartingUrl(claim.source_url);
 check(typeof safe==='string'&&safe===claim.source_url&&new URL(safe).protocol==='https:','QUALIFICATION_SOURCE_UNSAFE');
 check(claim.source_kind==='firm_published'?host(safe)===firm.host:host(safe)!==firm.host,'QUALIFICATION_SOURCE_HOST_MISMATCH');
 // External publisher is not accepted as an authority automatically; reviewer must review identity and authority.
 check(day(claim.source_observed_on)&&claim.source_observed_on<=today,'QUALIFICATION_SOURCE_DATE_INVALID');
 if(claim.kind==='service')check(Object.hasOwn(SPECIALTIES,claim.value)&&claim.source_kind==='firm_published','QUALIFICATION_SERVICE_INVALID');
 if(claim.kind==='founded_year')check(/^\d{4}$/.test(claim.value)&&Number(claim.value)>=1800&&Number(claim.value)<=Number(today.slice(0,4)),'QUALIFICATION_YEAR_INVALID');
 if(claim.kind==='credential')check(claim.source_kind==='issuer_published'&&day(claim.valid_until)&&claim.valid_until>=claim.source_observed_on,'QUALIFICATION_CREDENTIAL_ISSUER_REQUIRED');
 else check(claim.valid_until===null,'QUALIFICATION_UNEXPECTED_VALIDITY_DATE');
 return claim;
}
function checkDuplicates(claims){
 const ids=new Set(),semantic=new Set(),counts=new Map(),founded=new Set();
 for(const {id,claim} of claims){
  const key=JSON.stringify([claim.directory_key,claim.kind,claim.value.normalize('NFKC').toLowerCase()]);
  const count=(counts.get(claim.directory_key)||0)+1;counts.set(claim.directory_key,count);
  check(!ids.has(id)&&!semantic.has(key)&&count<=MAX_PER_FIRM,'QUALIFICATION_DUPLICATE_OR_LIMIT');
  if(claim.kind==='founded_year'){check(!founded.has(claim.directory_key),'QUALIFICATION_CONFLICTING_FOUNDING_YEAR');founded.add(claim.directory_key);}
  ids.add(id);semantic.add(key);
 }
}
function checkFresh(claim,reviewedOn,today){
 return Date.parse(today)-Date.parse(claim.source_observed_on)<=MAX_AGE_DAYS*DAY&&
 Date.parse(today)-Date.parse(reviewedOn)<=MAX_AGE_DAYS*DAY&&(!claim.valid_until||claim.valid_until>=today);
}
export function evidenceBatch(raw,index,prior,today=todayUtc()){
 check(exact(raw,['schema','claims'])&&raw.schema===EVIDENCE_SCHEMA&&Array.isArray(raw.claims)&&raw.claims.length>0&&raw.claims.length<=MAX_CLAIMS,'QUALIFICATION_EVIDENCE_SHAPE');
 const claims=raw.claims.map(claim=>({id:digest(validateClaim(claim,index,prior,today)),claim}));
 checkDuplicates(claims);
 const evidence_sha256=digest({schema:EVIDENCE_SCHEMA,claims});
 return {claims,evidence_sha256};
}
export function createWorksheet(batch){
 return {schema:WORKSHEET_SCHEMA,evidence_sha256:batch.evidence_sha256,decisions:batch.claims.map(x=>({id:x.id,decision:'pending',reviewed_on:null,reviewer:null,note:null}))};
}
export function reviewWorksheet(batch,worksheet,today=todayUtc()){
 check(exact(worksheet,['schema','evidence_sha256','decisions'])&&worksheet.schema===WORKSHEET_SCHEMA&&worksheet.evidence_sha256===batch.evidence_sha256&&Array.isArray(worksheet.decisions)&&worksheet.decisions.length===batch.claims.length,'QUALIFICATION_WORKSHEET_MISMATCH');
 const byId=new Map(batch.claims.map(x=>[x.id,x.claim])),seen=new Set(),approved=[],counts={pending:0,approved:0,rejected:0,deferred:0};
 for(const d of worksheet.decisions){
  check(exact(d,reviewFields)&&byId.has(d.id)&&!seen.has(d.id)&&Object.hasOwn(counts,d.decision),'QUALIFICATION_DECISION_INVALID');seen.add(d.id);
  const claim=byId.get(d.id);counts[d.decision]++;
  if(d.decision==='pending'){check(d.reviewed_on===null&&d.reviewer===null&&d.note===null,'QUALIFICATION_PENDING_HAS_REVIEW');continue;}
  check(day(d.reviewed_on)&&d.reviewed_on>=claim.source_observed_on&&d.reviewed_on<=today&&clean(d.reviewer,80)&&clean(d.note,500),'QUALIFICATION_REVIEW_ATTESTATION_REQUIRED');
  if(d.decision==='approved'){
   check(checkFresh(claim,d.reviewed_on,today),'QUALIFICATION_EVIDENCE_STALE');
   approved.push({id:d.id,claim,reviewed_on:d.reviewed_on,reviewer:d.reviewer});
  }
 }
 return {counts,complete:counts.pending===0,approved:approved.sort((a,b)=>a.id.localeCompare(b.id))};
}
export function makeManifest(approved){
 const payload={schema:QUALIFICATION_SCHEMA,records:approved};
 return {...payload,content_sha256:digest(payload)};
}
export function validateManifest(raw,index,prior,today=todayUtc()){
 check(exact(raw,['schema','records','content_sha256'])&&raw.schema===QUALIFICATION_SCHEMA&&Array.isArray(raw.records)&&raw.records.length<=MAX_CLAIMS&&raw.content_sha256===digest({schema:raw.schema,records:raw.records}),'QUALIFICATION_MANIFEST_INVALID');
 for(const r of raw.records){
  check(exact(r,approvedFields),'QUALIFICATION_APPROVAL_SHAPE');
  const c=validateClaim(r.claim,index,prior,today);
  check(r.id===digest(c)&&day(r.reviewed_on)&&r.reviewed_on>=c.source_observed_on&&r.reviewed_on<=today&&clean(r.reviewer,80),'QUALIFICATION_APPROVAL_INVALID');
 }
 checkDuplicates(raw.records);
 const active=raw.records.filter(r=>checkFresh(r.claim,r.reviewed_on,today));
 return {status:'available',records:active,expired:raw.records.length-active.length};
}
export function readJsonBounded(path){
 const s=fs.lstatSync(path);
 check(s.isFile()&&!s.isSymbolicLink()&&s.size<=5_000_000,'QUALIFICATION_FILE_UNSAFE');
 return JSON.parse(fs.readFileSync(path,'utf8').replace(/^\uFEFF/,''));
}
export function loadQualificationLayer(root,prior,deps,today=todayUtc()){
 try{return validateManifest(readJsonBounded(join(root,'data','consultantQualifications.json')),identityIndex(prior,deps),prior,today);}
 catch{return {status:'unavailable',records:[],expired:null};}
}
export function decorateQualifications(directory,layer){
 const available=layer.status==='available',byKey=new Map(),facets=Object.fromEntries(Object.keys(SPECIALTIES).map(k=>[k,0]));
 for(const r of available?layer.records:[]){
  const arr=byKey.get(r.claim.directory_key)||[];arr.push(r);byKey.set(r.claim.directory_key,arr);
 }
 let documented=0,claims=0;
 const cards=directory.cards.map(card=>{
  if(!available)return {...card,qualification_profile:{status:'unavailable',specialties:[],evidence:[]}};
  // Only rows already reconciled and not on a CM2.1 research hold reach this function.
  const matches=(byKey.get(card.directory_key)||[]).filter(r=>r.claim.firm_name===card.name);
  const evidence=matches.map(({id,claim:c,reviewed_on})=>({id,kind:c.kind,value:c.value,source_kind:c.source_kind,source_url:c.source_url,source_publisher:c.source_publisher,source_observed_on:c.source_observed_on,reviewed_on,valid_until:c.valid_until,evidence_summary:c.evidence_summary}));
  const specialties=[...new Set(evidence.filter(c=>c.kind==='service').map(c=>c.value))].sort();
  for(const s of specialties)facets[s]++;
  if(evidence.length)documented++;
  claims+=evidence.length;
  return {...card,qualification_profile:{status:evidence.length?'documented':'unreviewed',specialties,evidence}};
 });
 return {cards,summary:{schema:QUALIFICATION_SCHEMA,status:layer.status,documented_profiles:available?documented:null,unreviewed_profiles:available?cards.length-documented:null,published_claims:available?claims:null,expired_claims:available?layer.expired:null,specialties:available?Object.entries(SPECIALTIES).map(([key,label])=>({key,label,count:facets[key]})):[],professional_quality_ranked:false,qualification_certification:false}};
}
