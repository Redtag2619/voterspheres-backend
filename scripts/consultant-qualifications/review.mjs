// Offline evidence review. No .env, pool, HTTP, provider calls, or auto-install.
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {loadPrior} from '../../services/consultantDirectory/prior.mjs';
import {identityIndex,evidenceBatch,createWorksheet,reviewWorksheet,makeManifest,validateManifest,readJsonBounded} from '../../services/consultantDirectory/qualifications.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url));
const fail=code=>{throw Object.assign(Error(code),{code});};
const write=(path,value)=>fs.writeFileSync(resolve(path),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});
try{
 const args=Object.create(null);
 for(const a of process.argv.slice(2)){
  const m=/^--(evidence|template-out|review|manifest-out|queue-out|validate-manifest)=(.+)$/.exec(a);
  if(!m||Object.hasOwn(args,m[1]))fail('INVALID_CM3_ARGUMENT');args[m[1]]=m[2];
 }
 const {prior,deps}=await loadPrior(root),index=identityIndex(prior,deps);
 const base={ok:true,phase:'CM.3',mode:'offline; no production changes',canonical_firms:index.size,database_connections:0,database_writes:0,provider_requests:0};
 if(args['validate-manifest']){
  if(Object.keys(args).length!==1)fail('INVALID_CM3_MODE');
  const result=validateManifest(readJsonBounded(resolve(args['validate-manifest'])),index,prior);
  console.log(JSON.stringify({...base,status:'manifest_validated',active_claims:result.records.length,expired_claims:result.expired,manifest_firms:new Set(result.records.map(r=>r.claim.directory_key)).size},null,2));
 }else if(args['queue-out']){
  if(Object.keys(args).length!==1)fail('INVALID_CM3_MODE');
  const queue=[...index].map(([directory_key,x])=>({directory_key,firm_name:x.name,website:x.website,status:'research_candidate_no_qualification_inferred'})).sort((a,b)=>a.firm_name.localeCompare(b.firm_name));
  write(args['queue-out'],queue);
  console.log(JSON.stringify({...base,status:'research_queue_exported',queue_records:queue.length},null,2));
 }else{
  if(!args.evidence||(args['template-out']&&args.review)||(args['manifest-out']&&!args.review))fail('INVALID_CM3_MODE');
  const batch=evidenceBatch(readJsonBounded(resolve(args.evidence)),index,prior);
  const worksheet=args.review?readJsonBounded(resolve(args.review)):createWorksheet(batch);
  const assessed=reviewWorksheet(batch,worksheet);
  if(args['template-out'])write(args['template-out'],worksheet);
  if(args['manifest-out']){
   if(!assessed.complete)fail('PENDING_REVIEW_DECISIONS');
   const manifest=makeManifest(assessed.approved);
   validateManifest(manifest,index,prior);
   // Refuses existing paths, including the live file installed in data/.
   write(args['manifest-out'],manifest);
  }
  console.log(JSON.stringify({...base,status:assessed.complete?'review_dispositions_complete_not_deployed':'manual_review_required',candidate_claims:batch.claims.length,candidate_firms:new Set(batch.claims.map(x=>x.claim.directory_key)).size,evidence_sha256:batch.evidence_sha256,decision_counts:assessed.counts,approved_firms:new Set(assessed.approved.map(x=>x.claim.directory_key)).size,manifest_exported:!!args['manifest-out'],authorization_to_deploy:false,independent_professional_quality_verified:false},null,2));
 }
}catch(error){
 const code=String(error.code||'CM3_REVIEW_FAILED');console.error(JSON.stringify({ok:false,phase:'CM.3',code:/^[A-Z0-9_]{2,96}$/.test(code)?code:'CM3_REVIEW_FAILED',database_writes:0},null,2));process.exitCode=1;
}
