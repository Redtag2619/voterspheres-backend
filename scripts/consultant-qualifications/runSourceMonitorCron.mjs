// CM.5.4: classify the fixed R3 source monitor's exit codes for Render Cron.
// Transport attention and incomplete rotation remain visible advisories, not
// evidence or approval. Invalid execution, pins or reports fail the job.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

export const BUILD='CM54-SOURCE-CRON-1';
const SOURCE_BUILD='CM52-SOURCE-AVAILABILITY-MONITOR-3';
const MANIFEST='1a83652a39ee3aa5784f718d690b181e77f3e0e6298f179271dddc05b6d00b66';
const IDENTITY='454ce5039e6794bd2a90fa1712cf293907ba0d5839e43440ee2a80a5e7a494f4';
const REGISTRY='14a9da8d4ae183a8eb4db0e59c8cbf5275fb9e24249fd9e76747d82795cc9e01';
const FILES=Object.freeze({
 'monitorSources.mjs':'c07ef854e6b278b60ea6d40898122fd75caf7339ef402690ed095f22df261233',
 'sourceAvailabilityCore.mjs':'4ce8b9c401f25f307517c2bbe5fccb37c2ff323445b19326ecf9ae78809e21e1'
});
const here=path.dirname(fileURLToPath(import.meta.url));
const hash=b=>createHash('sha256').update(b.toString('utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n')).digest('hex');
const validInt=(x,max)=>Number.isInteger(x)&&x>=0&&x<=max;
const base={phase:'CM.5.4',build:BUILD,expected_source_build:SOURCE_BUILD,authorization_to_deploy:false,
 database_writes:0,qualification_records_changed:0,automatic_renewals:0,automatic_approvals:0,outreach_authorized:false};
const failed=(code,underlying=null)=>({...base,ok:false,status:'cron_monitor_failed',exit_code:1,code,underlying_exit_code:underlying});
const validDay=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
export function parseArgs(args){
 if(args.length===0||(args.length===1&&args[0]==='--preview'))return 'preview';
 if(args.length===1&&args[0]==='--live')return 'live';
 throw Object.assign(new Error('Invalid cron arguments'),{code:'INVALID_CRON_ARGUMENT'});
}
export function classify(result,mode){
 const code=result?.status;
 if(result?.error||result?.signal||![0,2,3].includes(code)||result?.stderr?.trim())return failed('MONITOR_EXECUTION_FAILED',Number.isInteger(code)?code:null);
 let r;try{r=JSON.parse(result.stdout);}catch{return failed('MONITOR_REPORT_INVALID',code);}
 const b=r?.baseline,i=r?.inventory,p=r?.plan;
 if(r?.phase!=='CM.5.2'||r?.build!==SOURCE_BUILD||r?.schema!=='cm52-source-availability-report-v1'||!validDay(r?.as_of_utc)||
  r.ok!==true||r.exit_code!==code||r.mode!==(mode==='live'?'read_only_live_transport_monitor':'offline_preview')||
  b?.verified!==true||b.manifest_sha256!==MANIFEST||b.canonical_identity_sha256!==IDENTITY||b.normalized_exception_registry_file_sha256!==REGISTRY||
  i?.canonical_firms!==305||i.published_claims!==736||i.historically_documented_firms!==300||i.source_exception_firms!==5||
  p?.manifest_sha256!==MANIFEST||p.scope!=='daily'||p.approved_source_urls!==319||p.exception_source_urls!==5||p.total_source_urls!==324||
  p.manifest_claims!==736||p.approved_evidence_rotation_days!==16||p.exception_rotation_days!==5||p.as_of_utc!==r.as_of_utc||
  ![5,22].includes(p.selected_targets)||!Array.isArray(p.targets)||p.targets.length!==p.selected_targets||
  ![4,21].includes(p.selected_approved_sources)||p.selected_exception_sources!==1||
  p.selected_approved_sources+p.selected_exception_sources!==p.selected_targets||
  ['database_connections','database_writes','provider_requests','application_files_changed','qualification_records_changed','automatic_approvals','automatic_renewals','deployments','research_exceptions_resolved'].some(k=>r[k]!==0)||
  ['authorization_to_deploy','outreach_authorized','source_content_reviewed','source_meaning_revalidated','automatic_source_replacement'].some(k=>r[k]!==false))
  return failed('MONITOR_REPORT_INCOMPATIBLE',code);
 if(mode==='preview'){
  if(code!==0||r.status!=='source_check_plan_ready'||r.source_network_requests!==0||r.dns_queries!==0||r.live_checks_performed!==false||r.source_transport_checks_attempted!==0)
   return failed('MONITOR_PREVIEW_INCONSISTENT',code);
 }else{
  const a=r.run, integrity=r.integrity, budget=a?.budget;
  const statuses={0:'source_checks_completed',2:'source_attention_required',3:'source_checks_partial'};
  if(r.status!==statuses[code]||a?.status!==r.status||a.exit_code!==code||
   integrity?.preflight_validated!==true||integrity.postflight_validated!==true||integrity.inputs_unchanged_during_live_run!==true||
   a.selected_targets!==p.selected_targets||!Array.isArray(a.results)||a.results.length!==p.selected_targets||
   !validInt(a.targets_not_completed,p.selected_targets)||!validInt(a.targets_requiring_transport_attention,p.selected_targets)||
   !validInt(a.attempted_targets,p.selected_targets)||r.source_transport_checks_attempted!==a.attempted_targets||
   a.targets_not_completed+a.targets_requiring_transport_attention>p.selected_targets||
   !validInt(budget?.http_requests,66)||!validInt(budget?.dns_queries,66)||!validInt(budget?.attempts,66)||
   budget.http_requests>budget.attempts||budget.dns_queries>budget.attempts||
   r.source_network_requests!==budget.http_requests||r.dns_queries!==budget.dns_queries||
   r.live_checks_performed!==(budget.http_requests>0)||
   a.results.some((x,j)=>x?.source_url!==p.targets[j]?.source_url||typeof x.status!=='string'||x.source_content_reviewed!==false)||
   a.results.filter(x=>x.status.startsWith('not_')).length!==a.targets_not_completed||
   a.results.filter(x=>!x.status.startsWith('not_')&&x.status!=='http_reachable_unreviewed').length!==a.targets_requiring_transport_attention||
   a.results.filter(x=>x.attempts>0).length!==a.attempted_targets||
   (code===3)!==(a.targets_not_completed>0)||(code===2)!==(a.targets_not_completed===0&&a.targets_requiring_transport_attention>0))
   return failed('MONITOR_LIVE_REPORT_INCONSISTENT',code);
 }
 return {...base,ok:true,status:mode==='preview'?'cron_preview_ready':code===0?'cron_source_checks_completed':code===2?'cron_transport_attention':'cron_transport_partial',
  exit_code:0,underlying_exit_code:code,advisory:code!==0,selected_targets_completed_without_attention:mode==='live'&&code===0,
  message:code===0?'Validated monitor result.': 'Transport advisory only; inspect the underlying report. No qualification records are renewed or approved.',
  report:r};
}
export function run(args=process.argv.slice(2),{spawn=spawnSync,root=process.cwd()}={}){
 let mode;try{mode=parseArgs(args);}catch{return failed('INVALID_CRON_ARGUMENT');}
 try{
  const rootReal=fs.realpathSync(root),dir=path.join(rootReal,'scripts','consultant-qualifications');
  if(path.relative(dir,fs.realpathSync(dir))!=='')return failed('MONITOR_EXECUTABLE_PIN_MISMATCH');
  for(const [name,pin] of Object.entries(FILES)){
   const f=path.join(dir,name),st=fs.lstatSync(f);
   if(!st.isFile()||st.isSymbolicLink()||st.size>100000||hash(fs.readFileSync(f))!==pin)return failed('MONITOR_EXECUTABLE_PIN_MISMATCH');
  }
  if(path.relative(dir,here)!=='')return failed('MONITOR_ROOT_MISMATCH');
  const allowed=new Set(['SYSTEMROOT','WINDIR','PATH','PATHEXT','TEMP','TMP','TMPDIR','LANG','LC_ALL']);
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>allowed.has(k.toUpperCase())||/^LC_[A-Z]+$/i.test(k)));
  const result=spawn(process.execPath,[path.join(dir,'monitorSources.mjs'),mode==='live'?'--live':'--preview'],{
   cwd:rootReal,encoding:'utf8',timeout:210000,maxBuffer:2_000_000,windowsHide:true,env});
  return classify(result,mode);
 }catch{return failed('CRON_EXECUTION_FAILED');}
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
 const report=run();console.log(JSON.stringify(report,null,2));process.exitCode=report.exit_code;
}
