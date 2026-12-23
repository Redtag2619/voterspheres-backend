/** Phase 5D.2: duplicate signals and structural integrity, aggregate-only. */
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {CATEGORIES,repositoryDependencies,publicStartingUrl,SQL} from './coverage5b.mjs';
import {loadBaseline,monitorSnapshot,sha,MONITOR_BASELINE_SHA256} from './monitor5d1.mjs';

export const PRIOR_MONITOR_SHA256='3d3832314b3cd156117d9f7089e466bbc829e5089351a10a278f51d6d1a04afe';
export const MAX_PAIR_INCIDENCES=100000;
const MAX_ROWS=10000,MAX_KEY_LENGTH=2048;
const SIGNALS=Object.freeze(['external_id','normalized_name','website_host','phone','email']);
const SCOPES=Object.freeze(['directory_only','directory_to_excluded','excluded_only']);
const CLASSES=Object.freeze(['external_id_overlap','multiple_signals','name_only','website_host_only','phone_only','email_only']);
const REQUIRED=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'];
const SOURCE='sourced_company_directory';
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const present=v=>v!==null&&v!==undefined&&(typeof v!=='string'||v.trim()!=='');
const usable=v=>typeof v==='string'&&v.trim()!==''&&v.length<=MAX_KEY_LENGTH;
const counts=keys=>Object.fromEntries(keys.map(k=>[k,0]));
const choose2=n=>n*(n-1)/2;
class Stop extends Error{constructor(code){super(code);this.code=code;}}
const check=(v,code)=>{if(!v)throw new Stop(code);};
const zero=()=>({authorized_to_write:false,fields_written:0,existing_records_changed:0,records_inserted:0,records_deleted:0,
 records_merged:0,external_requests:0,contact_delivery_verified:false,source_quality_independently_verified:false,outreach_authorized:false});
const alert=(severity,code,extra={})=>({origin:'5D.2',severity,code,...extra});
const finish=(report,now)=>({...report,integrity_monitor_sha256:sha(report),checked_at:now});
const policy=()=>({version:1,signals:[...SIGNALS],website_matching:'exact public hostname ignoring www prefix; no registrable-domain or redirect resolution',
 name_matching:'Unicode normalized exact name or vendor_name alias; common trailing legal suffixes removed; no fuzzy matching',
 phone_matching:'normalized main number; extensions ignored; known legacy vanity number supported',
 email_matching:'case-insensitive exact address; no plus-address or provider-specific alias collapsing',
 external_id_matching:'exact case-sensitive trimmed nonblank external ID',
 pair_scopes:[...SCOPES],max_scanned_rows:MAX_ROWS,max_pair_incidences:MAX_PAIR_INCIDENCES,max_key_characters:MAX_KEY_LENGTH,
 shared_contact_is_duplicate_proof:false,automatic_merge:false,automated_correction:false,raw_identity_output:false,duplicate_baseline_established:false});
export function options(args){
 if(args.length===0)return 'live';
 if(args.length===1&&args[0]==='--baseline')return 'baseline';
 if(args.length===1&&args[0]==='--help')return 'help';
 throw new Stop('UNSUPPORTED_READ_ONLY_OPTION');
}

const LEGAL_SUFFIXES=new Set(['llc','llp','lp','pllc','inc','incorporated','corp','corporation','ltd','limited','plc','pc','co','company']);
const SPLIT_SUFFIXES=[['p','l','l','c'],['l','l','c'],['l','l','p'],['p','l','c'],['l','p'],['p','c']];
export function nameKey(value){
 if(!usable(value))return null;
 const normalized=value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu,'')
  .replace(/['’‘]/g,'').replace(/&/g,' and ').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
 if(!normalized)return null;
 const tokens=normalized.split(/\s+/u);
 // Require a substantive stem. Common suffixes can be part of the name; these
 // matches are intentionally candidates, never authoritative identities.
 while(tokens.length){
  if(LEGAL_SUFFIXES.has(tokens.at(-1))){tokens.pop();continue;}
  const tail=SPLIT_SUFFIXES.find(s=>tokens.length>=s.length&&s.every((t,i)=>tokens[tokens.length-s.length+i]===t));
  if(tail){tokens.splice(-tail.length);continue;}
  break;
 }
 return tokens.length?tokens.join(' '):null;
}
export function hostKey(value){
 if(!usable(value))return null;
 const url=publicStartingUrl(value);
 if(!url)return null;
 try{return new URL(url).hostname.toLowerCase().replace(/^www\./,'')||null;}catch{return null;}
}
export function phoneKey(value){
 if(!usable(value))return null;
 let v=value.trim();
 if(/^\s*(?:1[-. ]*)?\(?855\)?[-. ]*WIN[-. ]*VOTE\s*$/i.test(v))return '8559468683';
 v=v.replace(/\s*(?:ext\.?|x|#)\s*\d{1,8}$/i,'');
 if(!/^\+?[0-9(). -]+$/.test(v))return null;
 const d=v.replace(/\D/g,'').replace(/^1(?=\d{10}$)/,'');
 return d.length>=7&&d.length<=15&&!/^(\d)\1+$/.test(d)?d:null;
}
export function emailKey(value){
 if(!usable(value))return null;
 const v=value.trim();
 return /^[^\s@<>?,;]+@[^\s@<>?,;]+\.[^\s@<>?,;]+$/.test(v)&&v.length<=254?v.toLowerCase():null;
}
const keyFns={external_id:v=>usable(v)?v.trim():null,normalized_name:nameKey,website_host:hostKey,phone:phoneKey,email:emailKey};
function signalValues(r,signal){
 if(signal==='normalized_name')return [r.name,r.vendor_name];
 if(signal==='website_host')return [r.website];
 return [r[signal]];
}
function pairScope(a,b){return a.directory&&b.directory?'directory_only':a.directory||b.directory?'directory_to_excluded':'excluded_only';}
function riskClass(mask){
 if(mask&1)return 'external_id_overlap';
 if((mask&(mask-1))!==0)return 'multiple_signals';
 return ({
  2:'name_only',4:'website_host_only',8:'phone_only',16:'email_only'
 })[mask];
}

/**
 * Bounded equality-key grouping; a pair may occur in multiple signal groups,
 * and aliases can overlap. Count pair incidences before materializing a union.
 * Keys and row IDs remain internal and never enter the report.
 */
export function scanSignals(deps,rows){
 check(Array.isArray(rows)&&rows.length<=MAX_ROWS,'SCAN_LIMIT_OR_INVALID_RESULT');
 const expected=new Map(deps.items.map(x=>[x.profile.external_id,x.category]));
 const sorted=[...rows].sort((a,b)=>cmp(String(a?.id),String(b?.id)));
 const seen=new Set();
 const records=sorted.map(r=>{
  check(r&&typeof r==='object'&&!Array.isArray(r)&&r.id!=null&&!seen.has(String(r.id)),'AMBIGUOUS_ROW_IDS');
  seen.add(String(r.id));
  const directory=expected.has(r.external_id);
  check(!directory||r.source===SOURCE,'AMBIGUOUS_DIRECTORY_SCOPE');
  check(directory||r.source!==SOURCE,'AMBIGUOUS_DIRECTORY_SCOPE');
  return {r,directory,category:directory?expected.get(r.external_id):'excluded'};
 });
 const maps=Object.fromEntries(SIGNALS.map(k=>[k,new Map()]));
 const summaries={};
 let totalIncidences=0;
 for(const signal of SIGNALS){
  const map=maps[signal],usableRows={directory:0,excluded:0},unmatchableRows={directory:0,excluded:0};
  for(let i=0;i<records.length;i++){
   const record=records[i],values=signalValues(record.r,signal);
   const keys=new Set(values.map(keyFns[signal]).filter(Boolean)),scope=record.directory?'directory':'excluded';
   if(keys.size)usableRows[scope]++;
   if(values.some(v=>present(v)&&!keyFns[signal](v)))unmatchableRows[scope]++;
   for(const k of keys){
    const group=map.get(k)??[];
    if(!map.has(k))map.set(k,group);
    group.push(i);
   }
  }
  const memberRows=new Set(),groupScopes=counts(SCOPES),incidenceScopes=counts(SCOPES);
  let groups=0,pairIncidences=0;
  for(const members of map.values()){
   if(members.length<2)continue;
   groups++;
   let d=0;
   for(const i of members){memberRows.add(i);d+=Number(records[i].directory);}
   const e=members.length-d;
   groupScopes[d&&e?'directory_to_excluded':d?'directory_only':'excluded_only']++;
   incidenceScopes.directory_only+=choose2(d);incidenceScopes.directory_to_excluded+=d*e;incidenceScopes.excluded_only+=choose2(e);
   pairIncidences+=choose2(members.length);
  }
  totalIncidences+=pairIncidences;
  summaries[signal]={groups,group_scopes:groupScopes,distinct_rows_in_groups:memberRows.size,
   directory_rows_in_groups:[...memberRows].filter(i=>records[i].directory).length,
   excluded_rows_in_groups:[...memberRows].filter(i=>!records[i].directory).length,
   pair_incidences:pairIncidences,pair_incidence_scopes:incidenceScopes,
   usable_key_rows:usableRows,nonblank_unmatchable_rows:unmatchableRows,unique_pairs:null};
 }
 const base={signal_groups:summaries,total_pair_incidences:totalIncidences,pair_incidence_limit:MAX_PAIR_INCIDENCES,scanned_rows:records.length};
 if(totalIncidences>MAX_PAIR_INCIDENCES)return {...base,pair_analysis_completed:false,unique_candidate_pairs:null,candidates:null};
 const pairs=new Map();
 for(let s=0;s<SIGNALS.length;s++){
  for(const members of maps[SIGNALS[s]].values()){
   for(let a=0;a<members.length;a++)for(let b=a+1;b<members.length;b++){
    // Sorted member indices permit a collision-free numeric key.
    const key=members[a]*records.length+members[b];
    pairs.set(key,(pairs.get(key)??0)|(1<<s));
   }
  }
 }
 const byScope=counts(SCOPES),byClass=counts(CLASSES),scopeByClass=Object.fromEntries(CLASSES.map(k=>[k,counts(SCOPES)]));
 const signalUnique=counts(SIGNALS),patternCounts={},participating=new Set(),byCategory=counts([...CATEGORIES,'excluded']);
 let crossCategory=0;
 for(const [key,mask] of pairs){
  const i=Math.floor(key/records.length),j=key%records.length,a=records[i],b=records[j];
  const scope=pairScope(a,b),kind=riskClass(mask);
  check(kind,'INVALID_SIGNAL_CLASS');
  byScope[scope]++;byClass[kind]++;scopeByClass[kind][scope]++;
  participating.add(i);participating.add(j);
  if(a.directory&&b.directory&&a.category!==b.category)crossCategory++;
  const signals=SIGNALS.filter((s,k)=>mask&(1<<k));
  for(const s of signals)signalUnique[s]++;
  const p=signals.join('+');patternCounts[p]=(patternCounts[p]??0)+1;
 }
 for(const i of participating)byCategory[records[i].category]++;
 for(const s of SIGNALS)summaries[s].unique_pairs=signalUnique[s];
 check(Object.values(byScope).reduce((a,b)=>a+b,0)===pairs.size&&Object.values(byClass).reduce((a,b)=>a+b,0)===pairs.size,'CANDIDATE_COUNTS_MISMATCH');
 return {...base,pair_analysis_completed:true,unique_candidate_pairs:pairs.size,
  candidates:{pairs_by_scope:byScope,pairs_by_class:byClass,scope_by_class:scopeByClass,
   pairs_by_signal_pattern:patternCounts,distinct_participating_rows:participating.size,
   participating_rows_by_category:byCategory,cross_category_directory_pairs:crossCategory}};
}

function prefix(b,expectedMonitor){
 return {phase:'5D.2',mode:'read only; vendor duplicate and data integrity monitoring',baseline_sha256:sha(b),
  baseline_inventory_sha256:b.inventory_sha256,baseline_all_scanned_rows_sha256:b.all_scanned_rows_sha256,
  source_phase:'5D.1',source_monitor_sha256:expectedMonitor,policy:policy(),auto_rebaseline:false,
  duplicate_baseline_established:false,monitoring_scheduler_configured:false,database_connections:1,
  independent_full_column_prepost_audit:false,independent_fec_or_opportunity_table_audit:false,...zero()};
}
export function offlineBaseline(b){
 return {...prefix(b,PRIOR_MONITOR_SHA256),ok:true,mode:'offline policy and baseline inspection',status:'baseline_pin_validated',
  database_connections:0,live_baseline_verified:false,duplicate_scan_performed:false,expected_resources:b.coverage.total,
  expected_rows:b.total_vendor_rows_scanned,expected_excluded_rows:b.excluded_rows};
}
/** Production CLI always uses loadBaseline and PRIOR_MONITOR_SHA256. */
export function integritySnapshot(deps,rows,b,now=new Date().toISOString(),expectedMonitor=PRIOR_MONITOR_SHA256){
 let m;
 try{m=monitorSnapshot(deps,rows,b,now);}catch{throw new Stop('BASELINE_MONITOR_VALIDATION_FAILED');}
 const common={...prefix(b,expectedMonitor),baseline_monitor_status:m.status,baseline_monitor_sha256:m.monitor_sha256,
  prior_monitor_fingerprint_matches:m.monitor_sha256===expectedMonitor,live_baseline_verified:m.healthy===true&&m.monitor_sha256===expectedMonitor,
  inventory_matches_baseline:m.inventory_matches_baseline??null,scanned_rows_match_baseline:m.scanned_rows_match_baseline??null,
  scope:m.scope,coverage:m.coverage,quality:m.quality??null,resources_preserved:m.resources_preserved??null};
 const alerts=m.alerts.map(a=>({...a,origin:'5D.1'}));
 if(m.status==='inventory_scope_invalid'){
  return finish({...common,ok:false,healthy:false,status:'inventory_scope_invalid',severity:'critical',exit_code:2,
   duplicate_scan_performed:false,duplicate_scan:null,review_required:true,alerts,alert_counts:{critical:alerts.filter(a=>a.severity==='critical').length,warning:alerts.filter(a=>a.severity==='warning').length}},now);
 }
 if(m.healthy&&m.monitor_sha256!==expectedMonitor)alerts.push(alert('critical','PRIOR_MONITOR_PIN_MISMATCH'));
 const d=scanSignals(deps,rows);
 if(!d.pair_analysis_completed)alerts.push(alert('critical','PAIR_ANALYSIS_LIMIT_EXCEEDED',{pair_incidences:d.total_pair_incidences,limit:d.pair_incidence_limit}));
 if(d.signal_groups.external_id.groups)alerts.push(alert('critical','EXTERNAL_ID_OVERLAP_REVIEW_REQUIRED',{groups:d.signal_groups.external_id.groups}));
 if(d.pair_analysis_completed){
  const p=d.candidates.pairs_by_class;
  if(p.multiple_signals)alerts.push(alert('warning','MULTIPLE_SIGNAL_CANDIDATES_REVIEW_REQUIRED',{pairs:p.multiple_signals}));
  const single=p.name_only+p.website_host_only+p.phone_only+p.email_only;
  if(single)alerts.push(alert('warning','SINGLE_SIGNAL_CANDIDATES_REVIEW_REQUIRED',{pairs:single}));
  const mixed=d.candidates.pairs_by_scope.directory_to_excluded;
  if(mixed)alerts.push(alert('warning','DIRECTORY_TO_EXCLUDED_CANDIDATES_REVIEW_REQUIRED',{pairs:mixed}));
 }
 const directoryUnmatchable=Object.fromEntries(SIGNALS.map(s=>[s,d.signal_groups[s].nonblank_unmatchable_rows.directory]));
 if(Object.values(directoryUnmatchable).some(n=>n>0))alerts.push(alert('warning','DIRECTORY_UNMATCHABLE_VALUE_REVIEW_REQUIRED',{nonblank_unmatchable_rows_by_signal:directoryUnmatchable}));
 const excludedUnmatchable=Object.fromEntries(SIGNALS.map(s=>[s,d.signal_groups[s].nonblank_unmatchable_rows.excluded]));
 if(Object.values(excludedUnmatchable).some(n=>n>0))alerts.push(alert('warning','EXCLUDED_ROW_UNMATCHABLE_VALUE_REVIEW_REQUIRED',{nonblank_unmatchable_rows_by_signal:excludedUnmatchable}));
 const severity=alerts.some(a=>a.severity==='critical')?'critical':alerts.length?'warning':'none';
 const healthy=severity==='none';
 return finish({...common,ok:d.pair_analysis_completed,healthy,status:healthy?'integrity_healthy':severity==='critical'?'critical_review_required':'integrity_review_required',
  severity,exit_code:healthy?0:2,duplicate_scan_performed:true,duplicate_scan:d,review_required:!healthy,
  confirmed_duplicate_entities:null,confirmed_legal_entity_equivalence:false,automatic_merge_authorized:false,
  alerts,alert_counts:{critical:alerts.filter(a=>a.severity==='critical').length,warning:alerts.filter(a=>a.severity==='warning').length}},now);
}
export async function run(client,deps,b,now,expectedMonitor=PRIOR_MONITOR_SHA256){
 let open=false,report;
 try{
  await client.query(SQL.begin);open=true;
  for(const q of [SQL.statement,SQL.lock,SQL.idle,SQL.timezone])await client.query(q);
  const cols=(await client.query(SQL.schema)).rows.map(c=>c.column_name);
  check(REQUIRED.every(c=>cols.includes(c))&&!cols.some(c=>['firm_id','tenant_id','workspace_id'].includes(c)),'UNEXPECTED_VENDOR_SCHEMA');
  const rows=(await client.query(SQL.inventory)).rows;
  report=integritySnapshot(deps,rows,b,now,expectedMonitor);
 }catch(e){
  if(open)try{await client.query(SQL.rollback);}catch{throw new Stop('READ_ONLY_ROLLBACK_UNCONFIRMED');}
  throw e instanceof Stop?e:new Stop('READ_ONLY_DATABASE_QUERY_FAILED');
 }
 try{await client.query(SQL.rollback);}catch{throw new Stop('READ_ONLY_ROLLBACK_UNCONFIRMED');}
 return report;
}
async function main(){
 const mode=options(process.argv.slice(2));
 if(mode==='help'){
  console.log('Phase 5D.2: node scripts/contact-enrichment/monitor5d2.mjs [--baseline|--help]');
  console.log('Default: same-snapshot Phase 5D.1 and aggregate duplicate monitor. Exit 0 healthy, 2 review required, 1 failed. No mutation, identity export, merge or rebaseline options.');return;
 }
 const b=loadBaseline(),deps=repositoryDependencies();
 check(sha(b)===MONITOR_BASELINE_SHA256,'MONITOR_BASELINE_PIN_MISMATCH');
 if(mode==='baseline'){console.log(JSON.stringify(offlineBaseline(b),null,2));return;}
 const db=await import('../../db/pool.js'),pool=db.pool??db.default?.pool??db.default;
 let client,report;
 try{client=await pool.connect();report=await run(client,deps,b);}
 finally{try{client?.release(true);}finally{await pool.end();}}
 console.log(JSON.stringify(report,null,2));process.exitCode=report.exit_code;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
 main().catch(e=>{
  const code=e instanceof Stop?e.code:'MONITOR_EXECUTION_FAILED';
  console.log(JSON.stringify({ok:false,phase:'5D.2',mode:'read only; vendor duplicate and data integrity monitoring',healthy:false,status:'monitor_failed',severity:'critical',exit_code:1,code,...zero()},null,2));
  process.exitCode=1;
 });
