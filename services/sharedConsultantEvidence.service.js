import fs from 'node:fs';
import {createPageEvidenceReader} from './directMailPageEvidence.service.js';
export const SHARED_EVIDENCE_POLICY='Historical Schedule B search evidence. Directory associations are unresolved query memberships, not verified firm identity. A committee match is not a verified candidate relationship. No reconciled totals, mailing counts, current clients, graph edges or scores are established.';
const fold=v=>String(v??'').normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/\s+/g,' ');
const invalid=()=>Object.assign(new Error('Invalid shared evidence scope'),{code:'INVALID_SHARED_EVIDENCE_SCOPE',statusCode:400});
const image=v=>typeof v==='string'&&/^\d{10,30}$/.test(v)?'https://docquery.fec.gov/cgi-bin/fecimg/?'+v:null;
export function createSharedEvidenceReader(snapshot){
 createPageEvidenceReader(snapshot); // Reuse the sealed-snapshot integrity gate.
 const firms=new Map(snapshot.firms.map(f=>[f.directory_id,f]));
 const str=(input,k,max=200)=>{const v=input[k]??'';if(typeof v!=='string'||v.length>max)throw invalid();return v.trim();};
 return function read(input={}){
  if(Object.keys(input).some(k=>!['mode','firm','committee','payee','cycle','page','limit'].includes(k)))throw invalid();
  const mode=str(input,'mode',20),firm=str(input,'firm'),committee=str(input,'committee',9).toUpperCase(),payee=str(input,'payee'),cycleValue=str(input,'cycle',4);
  if(!['directory','committee','payee'].includes(mode))throw invalid();
  if(mode==='directory'&&(!firms.has(firm)||committee||payee)||mode==='committee'&&(!/^C\d{8}$/.test(committee)||firm||payee)||mode==='payee'&&(fold(payee).length<3||firm||committee))throw invalid();
  if(cycleValue&&(!/^\d{4}$/.test(cycleValue)||Number(cycleValue)<1900||Number(cycleValue)>2200||Number(cycleValue)%2))throw invalid();
  const cycle=cycleValue?Number(cycleValue):null;
  const integer=(k,d,max)=>{const raw=input[k]??String(d);if(!/^\d+$/.test(String(raw)))throw invalid();const n=Number(raw);if(!Number.isSafeInteger(n)||n<1||n>max)throw invalid();return n;};
  const page=integer('page',1,100000),limit=integer('limit',10,50),available=!cycle||snapshot.cycles.includes(cycle);
  const rows=available?snapshot.records.filter(r=>(!cycle||Number(r.provider_record_key?.[0])===cycle)&&(mode==='directory'?r.directory_ids.includes(firm):mode==='committee'?r.fields.committee_id===committee:fold(r.fields.recipient_name)===fold(payee))):[];
  return {ok:true,source:'saved_direct_mail_search_snapshot',snapshot_sha256:snapshot.snapshot_sha256,audit_sha256:snapshot.audit_sha256,cutoff:snapshot.cutoff,cycles:snapshot.cycles,scope:{mode,firm,committee,payee,cycle},scope_status:available?'available':'period_not_in_snapshot',identity_status:'unresolved',candidate_relationship_status:'not_verified',page,limit,total_provider_versions:rows.length,has_more:page*limit<rows.length,
   records:rows.slice((page-1)*limit,page*limit).map(r=>({...structuredClone(r),filing_url:image(r.fields.image_number),source_status:image(r.fields.image_number)?'FEC filing linked; entry not independently checked':'Filing link unavailable',firm_identity_status:'unresolved',directory_associations:r.directory_ids.map(id=>({directory_id:id,name:firms.get(id)?.name||id,basis:'name-query membership only'}))})),
   directory:snapshot.firms.map(f=>({directory_id:f.directory_id,name:f.name})),policy:SHARED_EVIDENCE_POLICY};
 };
}
let cached;
function load(){
 if(!cached){const snapshot=JSON.parse(fs.readFileSync(new URL('../data/directMailPageEvidence.json',import.meta.url),'utf8'));const read=createSharedEvidenceReader(snapshot);cached={read,metadata:{ok:true,source:'saved_direct_mail_search_snapshot',snapshot_sha256:snapshot.snapshot_sha256,cutoff:snapshot.cutoff,cycles:snapshot.cycles,directory:snapshot.firms.map(f=>({directory_id:f.directory_id,name:f.name})),identity_status:'unresolved',policy:SHARED_EVIDENCE_POLICY}};}
 return cached;
}
export function getSharedConsultantEvidence(input){return load().read(input);}
export function getSharedEvidenceDirectory(){return structuredClone(load().metadata);}
export function buildCandidateSharedEvidence(bundle,read=getSharedConsultantEvidence){
 // Only use federal candidate identities already resolved by the existing bundle.
 const identities=Array.isArray(bundle?.identities)?bundle.identities:[];
 const committees=[...new Set(identities.filter(i=>/^[PHS][A-Z0-9]{8}$/i.test(String(i.candidate_id||''))).map(i=>String(i.committee_id||'').toUpperCase()).filter(id=>/^C\d{8}$/.test(id)))];
 const cycle=String(bundle?.resolved_context?.cycle??bundle?.requested_context?.cycle??'');
 const base={identity_status:'unresolved',candidate_relationship_status:'not_verified',usable_for_scores:false,policy:SHARED_EVIDENCE_POLICY};
 if(bundle?.resolution?.status==='ambiguous')return {...base,status:'candidate_identity_ambiguous',records:[],note:'Candidate identity is ambiguous; no committee evidence was attached.'};
 if(!committees.length)return {...base,status:'no_resolved_committee_reference',records:[],note:'No committee reference was available on the resolved federal identities. No candidate-name matching was attempted.'};
 if(!/^\d{4}$/.test(cycle)||Number(cycle)%2)return {...base,status:'cycle_unresolved',records:[],note:'An explicit transaction period is required before retrieving committee evidence.'};
 try{
  const windows=committees.slice(0,4).map(committee=>read({mode:'committee',committee,cycle,limit:'5'}));
  const records=[...new Map(windows.flatMap(w=>w.records).map(r=>[r.version_id,r])).values()];
  return {...base,status:windows.every(w=>w.scope_status==='period_not_in_snapshot')?'period_not_in_snapshot':'available',scope_basis:'committee references on resolved federal identities; candidate attribution not independently verified',cycle:Number(cycle),cutoff:windows[0]?.cutoff,snapshot_sha256:windows[0]?.snapshot_sha256,committee_references:committees.slice(0,4),committee_scope_truncated:committees.length>4,truncated:windows.some(w=>w.has_more),records,note:'At most five provider versions per committee and four committees. Empty or partial evidence is not zero activity. Do not sum these records or call the directory firms confirmed candidate vendors.'};
 }catch{return {...base,status:'unavailable',records:[],note:'Saved evidence could not be read; existing candidate intelligence remains available.'};}
}
export function appendSharedCandidateEvidence(bundle){
 const evidence=buildCandidateSharedEvidence(bundle);
 return {...bundle,shared_consultant_evidence:evidence,data:{...(bundle?.data||{}),shared_consultant_evidence:evidence}};
}
