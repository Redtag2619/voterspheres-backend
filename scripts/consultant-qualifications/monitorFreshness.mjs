// CM.5.1: offline, read-only professional qualification monitoring.
// No database, network requests, provider clients, filesystem writes, or automatic approval.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';

export const BUILD='CM51-QUALIFICATION-FRESHNESS-MONITOR-1';
const DAY=86400000, MAX_FILE=5_000_000, DETAIL_LIMIT=20;
const MANIFEST='data/consultantQualifications.json';
const CONFIG='scripts/contact-enrichment/coverage5b-baseline.json';
const CONFIG_PIN='64e8cdfec813a4065b79675547c3ae812eb09fe26b08091dbc4ba97d1517f861';
const PINS=Object.freeze({
 'services/consultantDirectory/canonical.mjs':'0b6aa1b04d1842dd3d188ee5cd6b824e7ca6f70e0c2207031541994061d8ba36',
 'services/consultantDirectory/prior.mjs':'85067ac2e51a2163b23847f1868974a285b0a66fba01cd03207c950c198b5383',
 'services/consultantDirectory/qualifications.mjs':'8778acd2945047c0354285c715279a505f227f9526bc1c676c362ef435364d8b',
 'scripts/contact-enrichment/coverage5b.mjs':'8e584a1ad30a4dcbc67054cc04a9973c64d7ac22227841479b89cbd4436648dd'
});
// Approved CM.4 closeout from Render commit 0c42cd6. An intentional renewal or
// directory change needs a new reviewed, version-controlled baseline; no CLI pin override.
export const BASELINE=Object.freeze({
 commit:'0c42cd6',
 manifest_sha256:'eef6dbc3754e391c458328b8c073468c23a8d1aaf383f13432c328cc29ba7868',
 identity_sha256:'454ce5039e6794bd2a90fa1712cf293907ba0d5839e43440ee2a80a5e7a494f4',
 canonical_firms:305, published_claims:732, documented_firms:296,
 exception_keys:Object.freeze([
  'directory:web:breaksomething.net',
  'directory:web:brightlinecomms.com',
  'directory:web:doylestrategiesllc.com',
  'directory:web:jtdstrategies.com',
  'directory:web:mhbmedia.com',
  'directory:web:screenstrategiesmedia.com',
  'directory:web:somethingelse.com',
  'directory:web:sweeneycampaigns.com',
  'directory:web:torres-ky.com'
 ])
});
class MonitorError extends Error{constructor(code){super(code);this.code=code;}}
const check=(ok,code)=>{if(!ok)throw new MonitorError(code);};
const hash=b=>createHash('sha256').update(b).digest('hex');
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const parse=b=>JSON.parse(b.toString('utf8').replace(/^\uFEFF/,''));
const dateOK=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
const dayString=t=>new Date(t).toISOString().slice(0,10);
const percent=(num,den)=>Number((100*num/den).toFixed(2));
const utcToday=()=>new Date().toISOString().slice(0,10);
const protection=()=>({mode:'read_only_local_manifest_monitor',database_connections:0,database_writes:0,
 provider_requests:0,source_network_requests:0,application_files_changed:0,qualification_records_changed:0,
 automatic_approvals:0,deployments:0,rankings_created:0,outreach_authorized:false,
 independent_professional_quality_verified:false,contact_delivery_verified:false,source_availability_rechecked:false,
 live_directory_database_reconciled:false,authorization_to_deploy:false});
const base=()=>({phase:'CM.5.1',build:BUILD,schema:'cm51-qualification-freshness-report-v1',...protection()});

// Every consumed path is fixed or drawn from the exact pinned Phase 5B config.
// Reject symbolic links/junctions and unexpected file types; reads are size-bounded.
function safeBytes(root,rel){
 const parts=rel.split('/');
 check(parts.every(p=>p&&p!=='.'&&p!=='..'&&!p.includes('\\')),'UNSAFE_MONITOR_PATH');
 let p=root;
 for(const part of parts.slice(0,-1)){
  p=path.join(p,part);
  const s=fs.lstatSync(p);
  check(s.isDirectory()&&!s.isSymbolicLink(),'UNSAFE_MONITOR_PATH');
 }
 p=path.join(p,parts.at(-1));
 const s=fs.lstatSync(p);
 check(s.isFile()&&!s.isSymbolicLink()&&s.size<=MAX_FILE&&path.relative(p,fs.realpathSync(p))==='','UNSAFE_OR_OVERSIZED_MONITOR_FILE');
 const fd=fs.openSync(p,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
 try{
  const before=fs.fstatSync(fd);
  check(before.isFile()&&before.dev===s.dev&&before.ino===s.ino&&before.size===s.size,'MONITOR_INPUT_CHANGED_DURING_READ');
  const buf=Buffer.alloc(s.size+1);
  let n=0;
  while(n<buf.length){const got=fs.readSync(fd,buf,n,buf.length-n,null);if(!got)break;n+=got;}
  const after=fs.fstatSync(fd);
  check(n===s.size&&after.size===s.size&&after.mtimeMs===before.mtimeMs,'MONITOR_INPUT_CHANGED_DURING_READ');
  return buf.subarray(0,n);
 }finally{fs.closeSync(fd);}
}
function noPublicationLock(root){
 try{fs.lstatSync(path.join(root,'data','.cm4-publication.lock'));}catch(e){if(e.code==='ENOENT')return;throw e;}
 throw new MonitorError('PUBLICATION_IN_PROGRESS');
}
function takeInputs(root){
 noPublicationLock(root);
 const hashes=new Map();
 const read=rel=>{const b=safeBytes(root,rel);hashes.set(rel,hash(b));return b;};
 for(const [rel,pin] of Object.entries(PINS)){
  const normalized=read(rel).toString('utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
  check(hash(normalized)===pin,'CM3_SOURCE_PIN_MISMATCH');
 }
 let config;
 try{config=parse(read(CONFIG));}catch(e){if(e instanceof MonitorError)throw e;throw new MonitorError('CANONICAL_CONFIG_INVALID');}
 check(hash(JSON.stringify(config))===CONFIG_PIN,'CANONICAL_CONFIG_PIN_MISMATCH');
 for(const pin of config.manifests){
  check(/^sourcedVendorImport(?:Batch\d+)?\.json$/.test(pin.file),'UNSAFE_MONITOR_PATH');
  read('data/'+pin.file); // existing repositoryDependencies() verifies each semantic pin
 }
 const bytes=read(MANIFEST);
 let manifest;
 try{manifest=parse(bytes);}catch{throw new MonitorError('QUALIFICATION_MANIFEST_JSON_INVALID');}
 return {hashes,manifest};
}
function verifyInputsUnchanged(root,hashes){
 noPublicationLock(root);
 for(const [rel,previous] of hashes)check(hash(safeBytes(root,rel))===previous,'MONITOR_INPUT_CHANGED_DURING_RUN');
 noPublicationLock(root);
}

// Mirror the CM.3 inclusive 365-day age rule and inclusive credential valid_until.
// The monitor also checks each calculated active status against validateManifest().
export function claimDeadline(record){
 const deadlines=[['source_age',Date.parse(record.claim.source_observed_on)+366*DAY],
  ['review_age',Date.parse(record.reviewed_on)+366*DAY]];
 if(record.claim.valid_until!==null)deadlines.push(['credential_validity',Date.parse(record.claim.valid_until)+DAY]);
 const t=Math.min(...deadlines.map(x=>x[1]));
 return {inactive_on:dayString(t),reasons:deadlines.filter(x=>x[1]===t).map(x=>x[0])};
}
function warningBand(days){
 return days<=0?'inactive':days<=30?'within_30_days':days<=60?'31_to_60_days':days<=90?'61_to_90_days':'beyond_90_days';
}

// A pure, testable evaluator. Production calls it with BASELINE and the actual UTC
// date. Fixture overrides are only a programmatic test interface, not CLI inputs.
export function evaluateFreshness({manifest,index,prior,qual,asOf,baseline=BASELINE,details=false}){
 check(dateOK(asOf),'UTC_DATE_INVALID');
 check(index.size===baseline.canonical_firms&&qual.digest([...index].sort((a,b)=>cmp(a[0],b[0])))===baseline.identity_sha256,'CANONICAL_IDENTITY_PIN_MISMATCH');
 let verified;
 try{verified=qual.validateManifest(manifest,index,prior,asOf);}
 catch{throw new MonitorError('QUALIFICATION_MANIFEST_INVALID');}
 check(manifest.content_sha256===baseline.manifest_sha256,'CM49_MANIFEST_PIN_MISMATCH');
 const documented=new Set(manifest.records.map(r=>r.claim.directory_key));
 check(manifest.records.length===baseline.published_claims&&documented.size===baseline.documented_firms,'CM49_BASELINE_COUNT_MISMATCH');
 const exceptionKeys=[...index.keys()].filter(k=>!documented.has(k)).sort(cmp);
 check(JSON.stringify(exceptionKeys)===JSON.stringify([...baseline.exception_keys].sort(cmp)),'CM49_EXCEPTION_PARTITION_MISMATCH');
 const activeIds=new Set(verified.records.map(r=>r.id));
 const bands={inactive:0,within_30_days:0,'31_to_60_days':0,'61_to_90_days':0,beyond_90_days:0},activeFirmLast=new Map(),items=[];
 const time=Date.parse(asOf);
 for(const record of manifest.records){
  const deadline=claimDeadline(record),days=(Date.parse(deadline.inactive_on)-time)/DAY,band=warningBand(days);
  check(Number.isInteger(days)&&(days>0)===activeIds.has(record.id),'FRESHNESS_SEMANTICS_MISMATCH');
  bands[band]++;
  if(days>0)activeFirmLast.set(record.claim.directory_key,Math.max(days,activeFirmLast.get(record.claim.directory_key)??0));
  if(days<=90)items.push({claim_id:record.id,directory_key:record.claim.directory_key,claim_kind:record.claim.kind,
   first_inactive_on:deadline.inactive_on,limiting_factors:deadline.reasons,days_until_inactive:days,band});
 }
 check(bands.inactive===verified.expired&&verified.records.length+bands.inactive===manifest.records.length,'FRESHNESS_SEMANTICS_MISMATCH');
 const within30=bands.within_30_days,within60=within30+bands['31_to_60_days'],within90=within60+bands['61_to_90_days'];
 const status=bands.inactive?'expired_evidence':within90?'renewal_warning':'healthy';
 const exit_code=bands.inactive?3:within90?2:0;
 const future=verified.records.map(r=>claimDeadline(r).inactive_on).sort(cmp);
 const firmRisk=n=>[...activeFirmLast.values()].filter(days=>days<=n).length;
 const sortedItems=items.sort((a,b)=>a.days_until_inactive-b.days_until_inactive||cmp(a.claim_id,b.claim_id));
 const limit=details?sortedItems.length:DETAIL_LIMIT;
 const report={...base(),ok:true,healthy:exit_code===0,status,exit_code,as_of_utc:asOf,
  baseline:{production_commit:baseline.commit,verified:true,expected_manifest_sha256:baseline.manifest_sha256,
   current_manifest_sha256:manifest.content_sha256,canonical_identity_sha256:baseline.identity_sha256,
   checksum_is_authentication:false},
  source_rules:{maximum_source_age_days:365,maximum_review_age_days:365,age_limit_inclusive:true,
   credential_valid_until_inclusive:true,first_inactive_day_based_on_utc:true,warning_horizons_days:[30,60,90],
   runtime_active_status_cross_checked:true},
  inventory:{canonical_firms:index.size,published_claims:manifest.records.length,
   historically_documented_firms:documented.size,undocumented_firms:exceptionKeys.length,
   documented_coverage_pct:percent(documented.size,index.size),active_claims:verified.records.length,expired_claims:bands.inactive,
   active_documented_firms:activeFirmLast.size,active_documentation_pct:percent(activeFirmLast.size,index.size),
   historically_documented_firms_without_active_claims:documented.size-activeFirmLast.size,
   firms_without_active_claims:index.size-activeFirmLast.size,source_exception_firms:exceptionKeys.length,
   source_exception_keys:exceptionKeys},
  freshness:{earliest_future_inactive_on:future[0]??null,claims_inactive_within_30_days:within30,
   claims_inactive_within_60_days:within60,claims_inactive_within_90_days:within90,cumulative_windows:true,
   mutually_exclusive_claim_bands:bands,
   firms_losing_last_active_claim_within_30_days:firmRisk(30),
   firms_losing_last_active_claim_within_60_days:firmRisk(60),
   firms_losing_last_active_claim_within_90_days:firmRisk(90)},
  alerts:[...(bands.inactive?[{code:'QUALIFICATION_EVIDENCE_EXPIRED',severity:'critical',claims:bands.inactive}]:[]),
   ...(within90?[{code:'QUALIFICATION_RENEWAL_DUE',severity:'warning',claims:within90}]:[])],
  action_items:{count:sortedItems.length,returned:Math.min(limit,sortedItems.length),truncated:sortedItems.length>limit,
   items:sortedItems.slice(0,limit)},
  automatic_renewal_performed:false,research_exceptions_rechecked:false,
  recommended_action:exit_code===3?'Review inactive evidence; retain existing records and use the authorized renewal workflow.':exit_code===2?'Schedule source and reviewer renewal before the first inactive day.':'No freshness renewal is currently due within 90 days; keep source exceptions open.'
 };
 return report;
}

export async function runMonitor({root=process.cwd(),asOf=utcToday(),baseline=BASELINE,details=false}={}){
 let canonicalRoot,inputs;
 try{canonicalRoot=fs.realpathSync(root);inputs=takeInputs(canonicalRoot);}
 catch(e){if(e instanceof MonitorError)throw e;throw new MonitorError('MONITOR_INPUT_UNAVAILABLE');}
 // Import only executable code with the exact source pins checked above.
 let prior,deps,index,qual;
 try{
  const module=await import(pathToFileURL(path.join(canonicalRoot,'services/consultantDirectory/prior.mjs')).href);
  qual=await import(pathToFileURL(path.join(canonicalRoot,'services/consultantDirectory/qualifications.mjs')).href);
  ({prior,deps}=await module.loadPrior(canonicalRoot));
  index=qual.identityIndex(prior,deps);
 }catch{throw new MonitorError('CANONICAL_BASELINE_INVALID');}
 const report=evaluateFreshness({manifest:inputs.manifest,index,prior,qual,asOf,baseline,details});
 try{verifyInputsUnchanged(canonicalRoot,inputs.hashes);}
 catch(e){if(e instanceof MonitorError)throw e;throw new MonitorError('MONITOR_INPUT_CHANGED_DURING_RUN');}
 return {...report,integrity:{source_modules_pinned:true,canonical_seed_validated:true,manifest_checksum_validated:true,
  exact_cm49_baseline_verified:true,inputs_unchanged_during_run:true,files_checked:inputs.hashes.size}};
}
async function main(argv){
 if(argv.length===1&&argv[0]==='--help'){
  console.log('From the backend repo: node scripts/consultant-qualifications/monitorFreshness.mjs [--details]\nRead-only stdout JSON. Exit 0 healthy, 2 warning, 3 expired, 1 validation/integrity failure. UTC date is automatic.');
  return;
 }
 const asOf=utcToday();
 try{
  check(argv.length===0||(argv.length===1&&argv[0]==='--details'),'INVALID_MONITOR_ARGUMENT');
  const report=await runMonitor({asOf,details:argv.length===1});
  console.log(JSON.stringify(report,null,2));
  process.exitCode=report.exit_code;
 }catch(e){
  const code=e instanceof MonitorError?e.code:'MONITOR_INTERNAL_FAILURE';
  console.log(JSON.stringify({...base(),ok:false,healthy:false,status:'monitor_failed',exit_code:1,as_of_utc:asOf,
   code,baseline:{production_commit:BASELINE.commit,verified:false,expected_manifest_sha256:BASELINE.manifest_sha256},
   inventory:null,freshness:null,alerts:[{code,severity:'critical'}],
   recommended_action:'Inspect the installed baseline, reviewed source files, and current publication state. Do not override a pin or approve records automatically.'},null,2));
  process.exitCode=1;
 }
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)await main(process.argv.slice(2));
