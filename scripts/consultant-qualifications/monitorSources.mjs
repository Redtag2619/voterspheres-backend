// CM.5.2 source availability: offline by default; explicit --live only.
// Fixed baseline/registry, no arbitrary URL, budget, DNS, date, or output paths.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {LIMITS,digest,makePlan,checkPlan,safeSourceUrl} from './sourceAvailabilityCore.mjs';

export const BUILD='CM52-SOURCE-AVAILABILITY-MONITOR-3';
export const PINS=Object.freeze({
 cm51_deployed_commit:"da262d0",
 identity_sha256:"454ce5039e6794bd2a90fa1712cf293907ba0d5839e43440ee2a80a5e7a494f4",
 cm49_reconciliation_sha256:"7c535efbc521eb39df4f9b0721b14c78e7f023d285dc99627245cd1d00189d31",
 manifest_sha256:"1a83652a39ee3aa5784f718d690b181e77f3e0e6298f179271dddc05b6d00b66",
 freshness_module_sha256:"3cc36a8fe641e3294fa2d844135dfdb0fbcf75e7a7df37894de3d505bdb3d01b",
 exception_registry_sha256:"14a9da8d4ae183a8eb4db0e59c8cbf5275fb9e24249fd9e76747d82795cc9e01",
 published_claims:736,
 documented_firms:300,
 exception_firms:5,
 approved_source_urls:319
});
const MANIFEST='data/consultantQualifications.json',FRESHNESS='scripts/consultant-qualifications/monitorFreshness.mjs';
const registryFile=fileURLToPath(new URL('./sourceExceptions.json',import.meta.url));
const MAX_BYTES=5_000_000;
const utcToday=()=>new Date().toISOString().slice(0,10);
const hash=b=>createHash('sha256').update(b).digest('hex');
const normalized=b=>b.toString('utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
const parse=b=>JSON.parse(b.toString('utf8').replace(/^\uFEFF/,''));
const exact=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
class MonitorError extends Error{constructor(code){super(code);this.code=code;}}
const check=(v,code)=>{if(!v)throw new MonitorError(code);};
const sanitized=e=>e instanceof MonitorError?e.code:'CM52_MONITOR_INTERNAL_FAILURE';
function safeBytes(root,rel){
 const parts=rel.split('/');
 check(parts.every(p=>p&&p!=='.'&&p!=='..'&&!p.includes('\\')),'UNSAFE_MONITOR_PATH');
 let p=root;
 try{
  for(const segment of parts.slice(0,-1)){p=path.join(p,segment);const s=fs.lstatSync(p);check(s.isDirectory()&&!s.isSymbolicLink(),'UNSAFE_MONITOR_PATH');}
  p=path.join(p,parts.at(-1));const s=fs.lstatSync(p);
  check(s.isFile()&&!s.isSymbolicLink()&&s.size<=MAX_BYTES&&path.relative(p,fs.realpathSync(p))==='','UNSAFE_OR_OVERSIZED_MONITOR_FILE');
  const fd=fs.openSync(p,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
  try{
   const a=fs.fstatSync(fd);check(a.isFile()&&a.size===s.size&&a.ino===s.ino&&a.dev===s.dev,'INPUT_CHANGED_DURING_READ');
   const b=Buffer.alloc(a.size+1);let offset=0;
   while(offset<b.length){const n=fs.readSync(fd,b,offset,b.length-offset,null);if(!n)break;offset+=n;}
   const z=fs.fstatSync(fd);check(offset===a.size&&z.size===a.size&&z.mtimeMs===a.mtimeMs,'INPUT_CHANGED_DURING_READ');
   return b.subarray(0,offset);
  }finally{fs.closeSync(fd);}
 }catch(e){if(e instanceof MonitorError)throw e;throw new MonitorError('MONITOR_INPUT_UNAVAILABLE');}
}
export function validateRegistry(registry,fresh,pins=PINS){
 check(exact(registry,['schema','baseline_manifest_sha256','cm49_reconciliation_sha256','exceptions'])&&
  registry.schema==='cm52-closed-research-exceptions-v1'&&registry.baseline_manifest_sha256===pins.manifest_sha256&&
  registry.cm49_reconciliation_sha256===pins.cm49_reconciliation_sha256&&Array.isArray(registry.exceptions)&&registry.exceptions.length===pins.exception_firms,'EXCEPTION_REGISTRY_INVALID');
 const seen=new Set();
 for(const r of registry.exceptions){
  check(exact(r,['directory_key','firm_name','source_url','status','next_review_requirement'])&&typeof r.directory_key==='string'&&
   !seen.has(r.directory_key)&&typeof r.firm_name==='string'&&r.firm_name.length>0&&r.firm_name.length<=160&&
   r.status==='withheld_source_exception'&&typeof r.next_review_requirement==='string'&&r.next_review_requirement.trim()===r.next_review_requirement&&
   r.next_review_requirement.length>0&&r.next_review_requirement.length<=500&&!/[\x00-\x1f\x7f<>]/.test(r.next_review_requirement),'EXCEPTION_REGISTRY_INVALID');
  let u;try{u=safeSourceUrl(r.source_url);}catch{throw new MonitorError('EXCEPTION_SOURCE_POLICY_INVALID');}
  check('directory:web:'+u.hostname.replace(/^www\./,'')===r.directory_key,'EXCEPTION_SOURCE_IDENTITY_MISMATCH');seen.add(r.directory_key);
 }
 check(JSON.stringify([...seen].sort())===JSON.stringify([...fresh.inventory.source_exception_keys].sort()),'EXCEPTION_PARTITION_MISMATCH');
 return registry;
}

// Tests inject synthetic pins and an isolated registry file through this function;
// CLI always uses the immutable production PINS and packaged registry.
export async function preflight({root=process.cwd(),asOf=utcToday(),pins=PINS,registryPath=registryFile}={}){
 let rroot,regRoot;
 try{rroot=fs.realpathSync(root);regRoot=fs.realpathSync(path.dirname(registryPath));}
 catch{throw new MonitorError('MONITOR_INPUT_UNAVAILABLE');}
 const freshBytes=safeBytes(rroot,FRESHNESS),regBytes=safeBytes(regRoot,path.basename(registryPath));
 check(hash(normalized(freshBytes))===pins.freshness_module_sha256,'CM51_MONITOR_SOURCE_PIN_MISMATCH');
 check(hash(normalized(regBytes))===pins.exception_registry_sha256,'EXCEPTION_REGISTRY_PIN_MISMATCH');
 let fresh;
 try{
  const {runMonitor}=await import(pathToFileURL(path.join(rroot,FRESHNESS)).href);
  fresh=await runMonitor({root:rroot,asOf});
 }catch(e){
  const code=typeof e?.code==='string'&&/^[A-Z0-9_]{1,80}$/.test(e.code)?e.code:'UNKNOWN';
  throw new MonitorError('CM51_BASELINE_REJECTED_'+code);
 }
 check(fresh.ok===true&&fresh.baseline.verified===true&&fresh.baseline.current_manifest_sha256===pins.manifest_sha256&&
  fresh.baseline.canonical_identity_sha256===pins.identity_sha256&&fresh.inventory.canonical_firms===305&&fresh.inventory.published_claims===pins.published_claims&&
  fresh.inventory.historically_documented_firms===pins.documented_firms&&fresh.inventory.source_exception_firms===pins.exception_firms&&fresh.integrity.inputs_unchanged_during_run===true,'CM51_BASELINE_INCOMPATIBLE');
 const manifestBytes=safeBytes(rroot,MANIFEST);
 let manifest,registry;
 try{manifest=parse(manifestBytes);registry=parse(regBytes);}catch{throw new MonitorError('MONITOR_JSON_INVALID');}
 check(exact(manifest,['schema','records','content_sha256'])&&Array.isArray(manifest.records)&&manifest.records.length===pins.published_claims&&
  manifest.content_sha256===pins.manifest_sha256&&digest({schema:manifest.schema,records:manifest.records})===pins.manifest_sha256,'MANIFEST_CONTENT_PIN_MISMATCH');
 validateRegistry(registry,fresh,pins);
 check(hash(safeBytes(rroot,FRESHNESS))===hash(freshBytes)&&hash(safeBytes(regRoot,path.basename(registryPath)))===hash(regBytes),'INPUT_CHANGED_DURING_PREFLIGHT');
 return {root:rroot,manifest,registry,fresh,snapshot:{monitor:hash(freshBytes),registry:hash(regBytes),manifest:hash(manifestBytes)}};
}
const protection=(counts=null,started=false)=>({
 database_connections:0,database_writes:0,provider_requests:0,
 source_network_requests:started?(counts?.http_requests??null):0, // HTTP attempts; DNS queries separate
 dns_queries:started?(counts?.dns_queries??null):0,application_files_changed:0,qualification_records_changed:0,
 automatic_approvals:0,automatic_renewals:0,deployments:0,rankings_created:0,outreach_authorized:false,
 independent_professional_quality_verified:false,contact_delivery_verified:false,live_directory_database_reconciled:false,
 source_content_reviewed:false,source_meaning_revalidated:false,research_exceptions_resolved:0,
 automatic_source_replacement:false,authorization_to_deploy:false
});
const base=()=>({phase:'CM.5.2',build:BUILD,schema:'cm52-source-availability-report-v1'});
export function parseArgs(args){
 if(args.length===1&&args[0]==='--help')return {help:true};
 check(args.every(a=>['--preview','--live','--exceptions-only'].includes(a))&&new Set(args).size===args.length&&
  !(args.includes('--preview')&&args.includes('--live')),'INVALID_MONITOR_ARGUMENT');
 return {live:args.includes('--live'),scope:args.includes('--exceptions-only')?'exceptions_only':'daily'};
}
const summarizedPlan=p=>({...p,targets:p.targets.map(({claim_ids,...target})=>({...target,linked_claim_count:claim_ids.length}))});
const rules=()=>({
 https_only:true,ipv4_public_only:true,validate_all_returned_ipv4_addresses:true,pin_resolved_address_to_tls_connection:true,
 dns_resolution_method:'system_lookup_isolated_child_process',dns_resolution_timeout_ms:LIMITS.dnsTimeoutMs,
 dns_child_process_timeout_kill_signal:'SIGKILL',dns_override_or_direct_resolver_fallback:false,
 cross_host_redirects_followed:false,same_normalized_host_redirects_only:true,query_or_fragment_allowed:false,
 tls_certificate_validation:true,head_first:true,range_get_on_head_405_or_501:true,body_read_or_retained:false,
 cookies_or_credentials_sent:false,follow_rate_limit_retry:false,concurrent_targets:1,
 maximum_targets:LIMITS.maximumTargets,maximum_network_attempts:LIMITS.maximumAttempts,
 maximum_attempts_per_target:LIMITS.attemptsPerTarget,maximum_redirects_per_target:LIMITS.maximumRedirects,
 attempt_timeout_ms:LIMITS.attemptTimeoutMs,target_timeout_ms:LIMITS.targetTimeoutMs,
 network_phase_budget_ms:LIMITS.runTimeoutMs,minimum_http_gap_ms:LIMITS.minimumHttpGapMs,
 historical_state_persisted:false,missed_daily_slices_automatically_caught_up:false
});
export async function execute({args=[],root=process.cwd(),asOf=utcToday(),pins=PINS,registryPath=registryFile,transport}={}){
 let options,plan,netResult,networkStarted=false;
 try{
  options=parseArgs(args);check(!options.help,'INVALID_MONITOR_ARGUMENT');
  const before=await preflight({root,asOf,pins,registryPath});
  try{plan=makePlan({manifest:before.manifest,registry:before.registry,asOf,mode:options.scope});}
  catch(e){throw new MonitorError(typeof e?.code==='string'&&/^[A-Z0-9_]+$/.test(e.code)?e.code:'SOURCE_PLAN_INVALID');}
  const info={...base(),as_of_utc:asOf,mode:options.live?'read_only_live_transport_monitor':'offline_preview',
   baseline:{verified:true,cm51_deployed_commit:pins.cm51_deployed_commit,manifest_sha256:pins.manifest_sha256,
    canonical_identity_sha256:pins.identity_sha256,normalized_exception_registry_file_sha256:pins.exception_registry_sha256,
    checksum_is_authentication:false},
   inventory:{canonical_firms:305,published_claims:pins.published_claims,historically_documented_firms:pins.documented_firms,active_claims:before.fresh.inventory.active_claims,
    active_documented_firms:before.fresh.inventory.active_documented_firms,source_exception_firms:pins.exception_firms,qualification_freshness_status:before.fresh.status},
   network_policy:rules(),plan:summarizedPlan(plan),all_source_urls_covered_this_run:false,
   note:'HTTP responses assess reachability only. No source content, current service scope, professional quality or exception resolution is certified.'};
  if(!options.live)return {...info,...protection(),ok:true,status:'source_check_plan_ready',exit_code:0,
   live_checks_performed:false,source_transport_checks_attempted:0,results:[],action:'Run with --live to execute only this UTC-selected public-source slice.'};
  networkStarted=true;
  netResult=await checkPlan(plan,transport);
  // Never report results as trustworthy if exact approved inputs changed during the run.
  const after=await preflight({root,asOf,pins,registryPath});
  check(digest(before.snapshot)===digest(after.snapshot),'INPUT_CHANGED_DURING_LIVE_RUN');
  return {...info,...protection(netResult.budget,true),ok:true,status:netResult.status,exit_code:netResult.exit_code,
   live_checks_performed:netResult.budget.http_requests>0,source_transport_checks_attempted:netResult.attempted_targets,
   integrity:{preflight_validated:true,postflight_validated:true,inputs_unchanged_during_live_run:true},
   run:netResult,action:netResult.exit_code===0?'Keep exception holds open. Continue the UTC rotation.':
    'Inspect transport alerts; manually reassess sources when appropriate. Do not renew, replace or approve claims from this report.'};
 }catch(e){
  return {...base(),as_of_utc:asOf,mode:options?.live?'read_only_live_transport_monitor':'offline_preview',
   ...protection(netResult?.budget,networkStarted),ok:false,status:'source_monitor_failed',exit_code:1,code:sanitized(e),
   baseline:{verified:false,expected_manifest_sha256:pins.manifest_sha256},inventory:null,plan:null,run:null,
   live_checks_performed:networkStarted?(netResult?netResult.budget.http_requests>0:null):false,
   all_source_urls_covered_this_run:false,action:'Inspect pinned inputs and the publication state. Never bypass a failed pin.'};
 }
}
async function main(){
 const args=process.argv.slice(2);
 if(args.length===1&&args[0]==='--help'){
  console.log('From backend root: node scripts/consultant-qualifications/monitorSources.mjs [--preview | --live] [--exceptions-only]\nDefault offline. --live makes bounded public HTTPS header checks. Exit 0 preview/completed, 2 transport attention, 3 partial, 1 validation/failure.');
  return;
 }
 const report=await execute({args});
 console.log(JSON.stringify(report,null,2));
 process.exitCode=report.exit_code;
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)await main();
