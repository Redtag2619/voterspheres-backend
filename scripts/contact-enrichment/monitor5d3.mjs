/** Phase 5D.3: syntactic website and recorded provenance review queues. No network or mutation. */
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isIP} from 'node:net';
import {CATEGORIES,repositoryDependencies,buildAudit,options as auditOptions,SQL} from './coverage5b.mjs';
import {loadBaseline,sha,MONITOR_BASELINE_SHA256} from './monitor5d1.mjs';
import {integritySnapshot,hostKey,PRIOR_MONITOR_SHA256} from './monitor5d2.mjs';

export const PRIOR_INTEGRITY_SHA256='86aa5c8a477985d884fc096608c87536ca136c7d60eaae1c5c31e3db8f20dbc6';
export const PAGE_SIZE=100;
const REQUIRED=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'];
const FIELDS=['source_url','website','phone','email','identity_source_url'];
const GROUPS=[...CATEGORIES,'excluded'];
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const present=v=>v!==null&&v!==undefined&&(typeof v!=='string'||v.trim()!=='');
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const inc=(o,k)=>{o[k]=(o[k]??0)+1;};
const sum=a=>a.reduce((n,v)=>n+v,0);
class Stop extends Error{constructor(code){super(code);this.code=code;}}
const check=(v,c)=>{if(!v)throw new Stop(c);};
const alert=(severity,code,extra={})=>({origin:'5D.3',severity,code,...extra});
const zero=()=>({authorized_to_write:false,fields_written:0,existing_records_changed:0,records_inserted:0,records_deleted:0,records_merged:0,
 external_requests:0,contact_delivery_verified:false,source_quality_independently_verified:false,evidence_externally_verified:false,outreach_authorized:false});
const policy=()=>({version:1,website_classification:'syntax and prior hostname-match policy only',provenance_classification:'recorded source URL syntax, applicability, and inherited directory metadata holds',
 directory_scope:'28 pinned manifests; excluded rows receive website review only',automatic_correction:false,auto_rebaseline:false,
 default_aggregate_only:true,private_queue_row_id_only:true,raw_website_contact_or_notes_output:false,page_size:PAGE_SIZE,
 monitoring_scheduler_configured:false,live_website_or_dns_checks:false,
 original_manifest_contact_source_difference_is_informational:true,source_context_cues_are_informational:true,missing_contact_is_not_a_provenance_fault:true});
export function options(args){
 if(!args.length)return {mode:'live',queue:null,page:1};
 if(args.length===1&&['--baseline','--help'].includes(args[0]))return {mode:args[0].slice(2),queue:null,page:1};
 const o={mode:'live',queue:null,page:1};let pageSeen=false;
 for(const a of args){
  if(/^--queue=(directory|excluded|all)$/.test(a)&&o.queue===null)o.queue=a.slice(8);
  else if(/^--page=[1-9][0-9]{0,2}$/.test(a)&&!pageSeen){o.page=Number(a.slice(7));pageSeen=true;}
  else throw new Stop('UNSUPPORTED_READ_ONLY_OPTION');
 }
 check(o.queue!==null,'QUEUE_SELECTOR_REQUIRED');return o;
}

/** Only a fixed reason code leaves this function; the input URL never does. */
export function classifyUrl(v){
 if(v===null||v===undefined)return 'missing_null';
 if(typeof v!=='string')return 'non_string';
 if(!v.trim())return 'blank';
 if(v.length>2048)return 'overlength';
 const t=v.trim();
 if(/^(?:n\/?a|none|null|unknown|not available|not applicable|tbd|[-–—]+)$/i.test(t))return 'placeholder_token';
 if(/[\x00-\x20\x7f]/.test(t)||/[\x00-\x1f\x7f]/.test(v))return 'control_or_internal_whitespace';
 if(!/^[a-z][a-z0-9+.-]*:/i.test(t))return 'missing_scheme';
 if(!/^https?:/i.test(t))return 'scheme_not_http';
 if(!/^https?:\/\//i.test(t)||/^https?:\/\/\//i.test(t)||t.includes('\\'))return 'noncanonical_http_syntax';
 let u;try{u=new URL(t);}catch{return 'malformed_url';}
 const h=u.hostname.toLowerCase();
 if(u.username||u.password)return 'credentials_in_url';
 if(u.port)return 'nondefault_port';
 if(isIP(h.replace(/^\[|\]$/g,'')))return 'ip_literal';
 if(!h.includes('.')||/\.(local|localhost|internal|test|invalid|example|onion|lan|home|corp|private)$/.test(h))return 'nonpublic_hostname';
 if(/^(?:[^.]+\.)*example\.(com|net|org)$/.test(h))return 'reserved_example_hostname';
 if(h.endsWith('.'))return 'trailing_dot';
 if(h.length>253||h.split('.').some(s=>!s||s.length>63||!(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(s))))return 'invalid_hostname_syntax';
 if(!hostKey(v))return 'other_prior_policy_rejection';
 return u.protocol==='https:'?'public_https_syntax':'public_http_syntax';
}
const syntaxOk=c=>c==='public_https_syntax'||c==='public_http_syntax';
const metric=()=>({rows:0,prior_matchable_rows:0,prior_nonblank_unmatchable_rows:0,syntax_accepted_rows:0,review_rows:0,classification_counts:{}});
const provenanceMetric=()=>({rows:0,applicable_fields:0,syntax_accepted_fields:0,missing_fields:0,invalid_fields:0,
 original_manifest_contact_source_differences:0,review_rows:0,metadata_unreadable_or_malformed_rows:0,field_classification_counts:{},contact_source_context_cue_counts:{},contact_source_fields_with_context_cues:0});
const queueMetric=()=>({rows:0,website_review_rows:0,provenance_review_rows:0,both_review_rows:0,reason_counts:{}});
const groupMetrics=f=>Object.fromEntries(GROUPS.map(k=>[k,f()]));
const safeId=id=>{
 const s=String(id);return /^(?:[0-9]{1,20}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(s)?s:null;
};
function addWebsite(m,c,matchable,unmatchable,review){
 m.rows++;m.prior_matchable_rows+=+matchable;m.prior_nonblank_unmatchable_rows+=+unmatchable;
 m.syntax_accepted_rows+=+syntaxOk(c);m.review_rows+=+review;inc(m.classification_counts,c);
}
// Path patterns are review cues, not a determination of page content or purpose.
export function contextCues(v){
 if(!syntaxOk(classifyUrl(v)))return [];
 const path=new URL(v.trim()).pathname.toLowerCase(),cues=[];
 if(/(?:privacy|terms(?:[-_]|\/|$)|policy|legal)/.test(path))cues.push('possible_policy_or_legal_context');
 if(/(?:career|hiring|jobs?(?:[-_]|\/|$)|recruitment)/.test(path))cues.push('possible_hiring_context');
 if(/(?:support|help-center|helpdesk)/.test(path))cues.push('possible_support_context');
 if(/(?:press(?:[-_]|\/|$)|media-kit|newsroom)/.test(path))cues.push('possible_press_context');
 if(/\.pdf$/.test(path))cues.push('document_source');
 return cues;
}
function addProvenance(m,fields,changed,badMetadata,review,context){
 m.rows++;for(const cues of context){if(cues.length)m.contact_source_fields_with_context_cues++;for(const cue of cues)inc(m.contact_source_context_cue_counts,cue);}
 m.original_manifest_contact_source_differences+=changed;m.metadata_unreadable_or_malformed_rows+=+badMetadata;m.review_rows+=+review;
 for(const [field,c] of fields){
  m.applicable_fields++;m.syntax_accepted_fields+=+syntaxOk(c);
  if(c==='missing_null'||c==='blank')m.missing_fields++;else if(!syntaxOk(c))m.invalid_fields++;
  const bucket=m.field_classification_counts[field]??(m.field_classification_counts[field]={});inc(bucket,c);
 }
}
function addQueue(m,w,p,reasons){
 m.rows++;m.website_review_rows+=+w;m.provenance_review_rows+=+p;m.both_review_rows+=+(w&&p);
 for(const reason of reasons)inc(m.reason_counts,reason);
}
export function scanReview(deps,rows,prior){
 const audit=buildAudit(deps,rows,auditOptions(['--scope=review']));
 const holds=new Map(audit.records.map(r=>[String(r.id),r.hold_reasons]));
 const expected=new Map(deps.items.map(x=>[x.profile.external_id,x]));
 const website={directory:metric(),excluded:metric(),by_category:groupMetrics(metric)};
 const provenance={directory:provenanceMetric(),excluded_rows_not_subject_to_directory_policy:0,
  by_category:Object.fromEntries(CATEGORIES.map(k=>[k,provenanceMetric()]))};
 const queue={directory:queueMetric(),excluded:queueMetric(),by_category:groupMetrics(queueMetric)};
 const entries=[];
 for(const r of [...rows].sort((a,b)=>cmp(String(a.id),String(b.id)))){
  const item=expected.get(r.external_id),directory=!!item,scope=directory?'directory':'excluded',cat=item?.category??'excluded';
  const c=classifyUrl(r.website),matchable=!!hostKey(r.website),unmatchable=present(r.website)&&!matchable;
  const w=new Set(),p=new Set();
  if(!syntaxOk(c)&&(directory||unmatchable||present(r.website)))w.add('website:'+c);
  if(directory&&!matchable&&syntaxOk(c))w.add('website:prior_policy_rejection');
  if(directory&&r.website!==item.profile.website)w.add('website:manifest_value_differs');
  if(directory){
   const profile=item.profile;
   const h=holds.get(String(r.id))??[];
   // Only website and recorded provenance/identity holds belong in this queue.
   for(const reason of h){
    if(reason==='website_requires_identity_review')w.add('website:inherited_'+reason);
    else if(['metadata_unreadable','metadata_malformed','metadata_identity_mismatch','website_provenance_mismatch',
      'contact_verification_metadata_changed','phone_missing_with_prior_evidence','email_missing_with_prior_evidence',
      'phone_provenance_missing_or_invalid','email_provenance_missing_or_invalid','directory_identity_drift'].includes(reason))
      p.add('provenance:inherited_'+reason);
   }
   let n;try{n=JSON.parse(r.notes_text);}catch{n=null;}
   const badMetadata=!object(n)||!object(n.field_sources);
   if(badMetadata)p.add('provenance:metadata_unreadable_or_malformed');
   const fields=[],context=[],sources=object(n?.field_sources)?n.field_sources:{};
   let changed=0;
   for(const f of FIELDS){
    const direct=f==='source_url'||f==='identity_source_url';
    const value=direct?n?.[f]:sources[f];
    const applicable=f==='source_url'||f==='website'||(f==='identity_source_url'?(present(profile[f])||present(value)):present(r[f]));
    if(!applicable)continue;
    const cls=classifyUrl(value);
    fields.push([f,cls]);
    if(['phone','email'].includes(f))context.push(contextCues(value));
    if(!syntaxOk(cls))p.add('provenance:'+f+':'+cls);
    if(['phone','email'].includes(f)&&present(profile.field_sources?.[f])&&present(value)&&value!==profile.field_sources[f])changed++;
   }
   for(const m of [provenance.directory,provenance.by_category[cat]])addProvenance(m,fields,changed,badMetadata,p.size>0,context);
  }else provenance.excluded_rows_not_subject_to_directory_policy++;
  for(const m of [website[scope],website.by_category[cat]])addWebsite(m,c,matchable,unmatchable,w.size>0);
  if(w.size||p.size){
   const reasons=[...w,...p].sort(cmp);
   for(const m of [queue[scope],queue.by_category[cat]])addQueue(m,w.size>0,p.size>0,reasons);
   entries.push({review_ref:sha(['5D.3:row',String(r.id)]),row_id:safeId(r.id),scope,category:cat,website_classification:c,
    prior_website_matchable:matchable,prior_nonblank_website_unmatchable:unmatchable,website_review:w.size>0,provenance_review:p.size>0,reasons});
  }
 }
 const sig=prior.duplicate_scan.signal_groups.website_host;
 for(const scope of ['directory','excluded']){
  check(website[scope].prior_matchable_rows===sig.usable_key_rows[scope]&&website[scope].prior_nonblank_unmatchable_rows===sig.nonblank_unmatchable_rows[scope],'PRIOR_WEBSITE_COUNTS_MISMATCH');
  check(website[scope].rows===sum(Object.values(website[scope].classification_counts)),'WEBSITE_COUNTS_MISMATCH');
 }
 check(website.directory.rows===1000&&website.excluded.rows===rows.length-1000&&
  provenance.directory.rows===1000&&provenance.excluded_rows_not_subject_to_directory_policy===rows.length-1000,'SCOPE_COUNTS_MISMATCH');
 check(entries.length===queue.directory.rows+queue.excluded.rows&&entries.length===sum(Object.values(queue.by_category).map(m=>m.rows)),'QUEUE_COUNTS_MISMATCH');
 check(provenance.directory.applicable_fields===provenance.directory.syntax_accepted_fields+provenance.directory.missing_fields+provenance.directory.invalid_fields,'PROVENANCE_COUNTS_MISMATCH');
 return {website,provenance,queue:{...queue,total_rows:entries.length,queue_sha256:sha(entries)},entries};
}
const prefix=(b,expectedMonitor,expectedIntegrity)=>({phase:'5D.3',mode:'read only; website and provenance review queues',
 baseline_sha256:sha(b),baseline_inventory_sha256:b.inventory_sha256,baseline_all_scanned_rows_sha256:b.all_scanned_rows_sha256,
 source_phase:'5D.2',expected_source_monitor_sha256:expectedMonitor,expected_source_integrity_sha256:expectedIntegrity,policy:policy(),
 auto_rebaseline:false,monitoring_scheduler_configured:false,independent_full_column_prepost_audit:false,independent_fec_or_opportunity_table_audit:false,...zero()});
export function offlineBaseline(b){
 return {...prefix(b,PRIOR_MONITOR_SHA256,PRIOR_INTEGRITY_SHA256),ok:true,mode:'offline policy and baseline inspection',status:'baseline_pin_validated',
 database_connections:0,live_baseline_verified:false,website_review_performed:false,provenance_review_performed:false,expected_resources:b.coverage.total,
 expected_rows:b.total_vendor_rows_scanned,expected_excluded_rows:b.excluded_rows};
}
function finish(body,now,entries,opts){
 const report={...body,website_provenance_monitor_sha256:sha(body),checked_at:now};
 if(opts.queue&&entries!==null){
  const selected=entries.filter(x=>opts.queue==='all'||x.scope===opts.queue);
  const pages=Math.ceil(selected.length/PAGE_SIZE);
  check(opts.page<=Math.max(1,pages),'QUEUE_PAGE_OUT_OF_RANGE');
  report.private_queue_page={scope:opts.queue,page:opts.page,page_size:PAGE_SIZE,total_rows:selected.length,total_pages:pages,
   shareable:false,entries:selected.slice((opts.page-1)*PAGE_SIZE,opts.page*PAGE_SIZE)};
 }
 return report;
}
export function reviewSnapshot(deps,rows,b,now=new Date().toISOString(),expectedMonitor=PRIOR_MONITOR_SHA256,
 expectedIntegrity=PRIOR_INTEGRITY_SHA256,opts=options([])){
 let prior;try{prior=integritySnapshot(deps,rows,b,now,expectedMonitor);}catch{throw new Stop('PRIOR_INTEGRITY_MONITOR_FAILED');}
 const common={...prefix(b,expectedMonitor,expectedIntegrity),database_connections:1,baseline_monitor_status:prior.baseline_monitor_status,
  source_monitor_sha256:prior.baseline_monitor_sha256,source_integrity_monitor_sha256:prior.integrity_monitor_sha256,
  prior_integrity_fingerprint_matches:prior.integrity_monitor_sha256===expectedIntegrity,prior_integrity_status:prior.status,
  live_baseline_verified:prior.live_baseline_verified,inventory_matches_baseline:prior.inventory_matches_baseline,
  scanned_rows_match_baseline:prior.scanned_rows_match_baseline,scope:prior.scope,coverage:prior.coverage,quality:prior.quality,
  resources_preserved:prior.resources_preserved,duplicate_candidate_pairs:prior.duplicate_scan?.unique_candidate_pairs??null,
  duplicate_pair_analysis_completed:prior.duplicate_scan?.pair_analysis_completed??false};
 const alerts=[...prior.alerts];
 if(prior.live_baseline_verified&&!common.prior_integrity_fingerprint_matches)alerts.push(alert('critical','PRIOR_INTEGRITY_PIN_MISMATCH'));
 if(!prior.duplicate_scan)return finish({...common,ok:false,healthy:false,status:'inventory_scope_invalid',severity:'critical',exit_code:2,
  website_review_performed:false,provenance_review_performed:false,website_review:null,provenance_review:null,review_queue:null,
  review_required:true,alerts,alert_counts:{critical:alerts.filter(a=>a.severity==='critical').length,warning:alerts.filter(a=>a.severity==='warning').length}},now,null,opts);
 const {website,provenance,queue,entries}=scanReview(deps,rows,prior);
 if(queue.directory.website_review_rows)alerts.push(alert('warning','DIRECTORY_WEBSITE_REVIEW_REQUIRED',{rows:queue.directory.website_review_rows}));
 if(queue.excluded.website_review_rows)alerts.push(alert('warning','EXCLUDED_WEBSITE_REVIEW_REQUIRED',{rows:queue.excluded.website_review_rows}));
 if(queue.directory.provenance_review_rows)alerts.push(alert('warning','DIRECTORY_PROVENANCE_REVIEW_REQUIRED',{rows:queue.directory.provenance_review_rows}));
 const severity=alerts.some(a=>a.severity==='critical')?'critical':alerts.length?'warning':'none',healthy=severity==='none';
 return finish({...common,ok:prior.ok,healthy,status:healthy?'website_provenance_healthy':severity==='critical'?'critical_review_required':'website_provenance_review_required',
  severity,exit_code:healthy?0:2,website_review_performed:true,provenance_review_performed:true,website_review:website,
  provenance_review:provenance,review_queue:queue,review_required:!healthy,alerts,
  alert_counts:{critical:alerts.filter(a=>a.severity==='critical').length,warning:alerts.filter(a=>a.severity==='warning').length}},now,entries,opts);
}
export async function run(client,deps,b,now,expectedMonitor=PRIOR_MONITOR_SHA256,expectedIntegrity=PRIOR_INTEGRITY_SHA256,opts=options([])){
 let open=false,report;
 try{
  await client.query(SQL.begin);open=true;
  for(const q of [SQL.statement,SQL.lock,SQL.idle,SQL.timezone])await client.query(q);
  const cols=(await client.query(SQL.schema)).rows.map(c=>c.column_name);
  check(REQUIRED.every(c=>cols.includes(c))&&!cols.some(c=>['firm_id','tenant_id','workspace_id'].includes(c)),'UNEXPECTED_VENDOR_SCHEMA');
  const rows=(await client.query(SQL.inventory)).rows;
  report=reviewSnapshot(deps,rows,b,now,expectedMonitor,expectedIntegrity,opts);
 }catch(e){
  if(open)try{await client.query(SQL.rollback);}catch{throw new Stop('READ_ONLY_ROLLBACK_UNCONFIRMED');}
  throw e instanceof Stop?e:new Stop('READ_ONLY_DATABASE_QUERY_FAILED');
 }
 try{await client.query(SQL.rollback);}catch{throw new Stop('READ_ONLY_ROLLBACK_UNCONFIRMED');}
 return report;
}
async function main(){
 const opts=options(process.argv.slice(2));
 if(opts.mode==='help'){
  console.log('Phase 5D.3: node scripts/contact-enrichment/monitor5d3.mjs [--baseline|--help|--queue=directory|--queue=excluded|--queue=all [--page=N]]');
  console.log('Default: aggregate only. Explicit queue pages include private row IDs. Exit 0 healthy, 2 review required, 1 failed. No mutation or website requests.');return;
 }
 const b=loadBaseline(),deps=repositoryDependencies();check(sha(b)===MONITOR_BASELINE_SHA256,'MONITOR_BASELINE_PIN_MISMATCH');
 if(opts.mode==='baseline'){console.log(JSON.stringify(offlineBaseline(b),null,2));return;}
 const db=await import('../../db/pool.js'),pool=db.pool??db.default?.pool??db.default;
 let client,report;
 try{client=await pool.connect();report=await run(client,deps,b,undefined,PRIOR_MONITOR_SHA256,PRIOR_INTEGRITY_SHA256,opts);}
 finally{try{client?.release(true);}finally{await pool.end();}}
 console.log(JSON.stringify(report,null,2));process.exitCode=report.exit_code;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
 main().catch(e=>{
  const code=e instanceof Stop?e.code:'MONITOR_EXECUTION_FAILED';
  console.log(JSON.stringify({ok:false,phase:'5D.3',mode:'read only; website and provenance review queues',healthy:false,status:'monitor_failed',severity:'critical',exit_code:1,code,...zero()},null,2));process.exitCode=1;
 });
