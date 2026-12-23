/** Phase 5C.6: independent committed-state audit; strictly read-only. */
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildAudit,options as auditOptions,repositoryDependencies,SQL} from './coverage5b.mjs';
import {PRODUCTION} from './priority5c1.mjs';
import {loadPins,loadEvidence} from './reconciliation5c2.mjs';
import {buildQueue,readReview,RECONCILIATION} from './review5c3.mjs';
import {productionApproval,validateApproval,APPROVAL_SHA256,REVIEW_QUEUE_SHA256} from './preview5c4.mjs';
// Import immutable hashes only. Never invoke any application function.
import {PLAN_SHA256,ROWS_SHA256} from './apply5c5.mjs';

export const POST_INVENTORY_SHA256='af3d1d0f6689815efb77c2e32b58342669bc002ee2c5c43f1a8d76ff64e14cfa';
export const POST_ROWS_SHA256='fee70af7edf1ff262608935b3e39f4216c74a6da4ecfc6cd23f7d648c6e05668';
const REQUIRED=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'];
const BATCH='contact-enrichment-5c5';
const FIELDS=['phone','email'];
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const serialized=v=>JSON.stringify(canonical(v));
const equal=(a,b)=>serialized(a)===serialized(b);
const sha=v=>createHash('sha256').update(serialized(v)).digest('hex');
const evidenceHash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const allHash=rows=>sha([...rows].sort((a,b)=>String(a.id)<String(b.id)?-1:String(a.id)>String(b.id)?1:0));
class Stop extends Error{constructor(code){super(code);this.code=code;}}
const check=(v,code)=>{if(!v)throw new Stop(code);};
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const own=(o,k)=>Object.hasOwn(o,k);
const fieldKey=(external,field)=>JSON.stringify([external,field]);
const COVER=['total','phone','email','both','neither','phone_only','email_only','missing_phone','missing_email','incomplete'];
const brief=c=>({...Object.fromEntries(COVER.map(k=>[k,c[k]])),at_least_one:c.total-c.neither});
const pct=(n,d)=>d?Number((100*n/d).toFixed(2)):null;
const metrics=c=>({...brief(c),coverage_pct:Object.fromEntries(['phone','email','both','neither','at_least_one'].map(k=>[k,pct(k==='at_least_one'?c.total-c.neither:c[k],c.total)]))});
export const BASELINE=Object.freeze({inventory_sha256:PRODUCTION.inventory_sha256,total:1000,phone:801,email:576,both:493,neither:116});
const TARGET=Object.freeze({total:1000,phone:820,email:622,both:504,neither:62,phone_only:316,email_only:118,missing_phone:180,missing_email:378,incomplete:496,at_least_one:938});
export const PRODUCTION_POST=Object.freeze({
 inventory:POST_INVENTORY_SHA256,rows:POST_ROWS_SHA256,plan:PLAN_SHA256,preRows:ROWS_SHA256,
 approval:APPROVAL_SHA256,reviewQueue:REVIEW_QUEUE_SHA256,reconciliation:RECONCILIATION,preInventory:PRODUCTION.inventory_sha256,reviewInventory:PRODUCTION.inventory_sha256,reviewReconciliation:RECONCILIATION,
 scanned:1002,priorityRecords:116,batches:17,findings:67,vendors:54,approved:65,phone:19,email:46,both:11,rejected:1,deferred:1,coverage:TARGET
});
export function options(args){
 const o={directory:null,manifest:null},seen=new Set();
 for(const arg of args){
  const key=arg.split('=')[0];check(!seen.has(key),'DUPLICATE_OPTION');seen.add(key);
  const target={'--evidence-dir':'directory','--manifest':'manifest'}[key];
  check(target&&arg.startsWith(key+'=')&&arg.length>key.length+1,'UNSUPPORTED_READ_ONLY_OPTION');
  o[target]=arg.slice(key.length+1);
 }
 check(o.directory&&o.manifest,'PRIVATE_INPUTS_REQUIRED');
 return o;
}
// Same normalization used by the 5C.1 validated findings and collision gate.
// The evidence bytes are pinned; no fresh contacts or revised values are accepted.
function contactKey(field,v){
 if(typeof v!=='string')return null;
 if(field==='email'){
  const s=v.trim().toLowerCase();
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/.test(s)&&s.length<=254&&!s.includes('..')?s:null;
 }
 if(/^\s*(?:1[-. ]*)?\(?855\)?[-. ]*WIN[-. ]*VOTE\s*$/i.test(v))return '8559468683';
 const s=v.trim().replace(/\s*(?:ext\.?|x|#)\s*\d{1,8}$/i,'');
 if(!/^\+?[0-9(). -]+$/.test(s))return null;
 const d=s.replace(/\D/g,'').replace(/^1(?=\d{10}$)/,'');
 return d.length>=7&&d.length<=15&&!/^(\d)\1+$/.test(d)?d:null;
}
function normalized(e){
 const key=contactKey(e.field,e.value);check(key,'INVALID_APPROVED_VALUE');
 if(e.field==='email')return key;
 check(/^[2-9]\d{2}[2-9]\d{6}$/.test(key)&&!/(?:ext\.?|x|#)/i.test(e.value)&&/^\+?[0-9(). -]+$/.test(e.value),'INVALID_APPROVED_PHONE');
 return key.slice(0,3)+'-'+key.slice(3,6)+'-'+key.slice(6);
}
function notesOf(row){
 try{const n=JSON.parse(row.notes_text);check(plain(n)&&plain(n.field_sources),'INVALID_DIRECTORY_NOTES');return n;}
 catch(e){if(e instanceof Stop)throw e;throw new Stop('INVALID_DIRECTORY_NOTES');}
}
function historyOf(n){
 check(!own(n,'contact_enrichment_history')||Array.isArray(n.contact_enrichment_history),'INVALID_ENRICHMENT_HISTORY');
 return n.contact_enrichment_history??[];
}
function exactHistoryFields(entries){
 return entries.map(e=>({field:e.field,source:e.source_url,checked_on:e.checked_on,candidate_sha256:e.candidate_sha256,
  value_sha256:sha(normalized(e)),purpose:'general_organization',manual_attestation_only:true}));
}
function isoStamp(v){return typeof v==='string'&&!Number.isNaN(Date.parse(v))&&new Date(v).toISOString()===v;}

// The CLI always uses the operator-observed production pins. Synthetic fixture
// tests pass separate in-memory pins; there is deliberately no CLI override.
export function auditCommitted(deps,rows,entries,manifest,bundle,pins,expected=PRODUCTION_POST,now){
 const approval=validateApproval(entries,manifest,expected.approval,now);
 check(manifest.review_queue_sha256===expected.reviewQueue&&manifest.reconciliation_sha256===expected.reviewReconciliation&&manifest.inventory_sha256===expected.reviewInventory,'REVIEW_FINGERPRINT_MISMATCH');
 check(entries.length===expected.findings&&approval.complete&&approval.counts.pending===0&&approval.counts.approved===expected.approved&&approval.counts.rejected===expected.rejected&&approval.counts.deferred===expected.deferred&&
  approval.approved_vendors===expected.vendors&&approval.approved_phone===expected.phone&&approval.approved_email===expected.email&&approval.approved_both===expected.both&&equal(approval.projected_coverage_if_later_applied,expected.coverage),'APPROVAL_TOTALS_MISMATCH');
 const a=buildAudit(deps,rows,auditOptions(['--summary']));
 check(a.inventory_sha256===expected.inventory,'POST_COMMIT_INVENTORY_DRIFT');
 check(rows.length===expected.scanned&&allHash(rows)===expected.rows,'POST_COMMIT_SCANNED_ROWS_DRIFT');
 const coverage=brief(a.coverage);
 check(equal(coverage,expected.coverage)&&coverage.total===1000&&a.scope.non_manifest_rows_excluded===2,'POST_COMMIT_COVERAGE_MISMATCH');
 check(a.coverage.research_holds===0&&a.coverage.shared_email_records===0&&a.coverage.shared_phone_records===0&&a.coverage.website_needs_review===0&&a.coverage.phone_format_review===0&&a.coverage.email_format_review===0&&a.coverage.phone_blank===0&&a.coverage.email_blank===0,'POST_COMMIT_AUDIT_HOLD');

 const directoryIds=new Set(deps.items.map(x=>x.profile.external_id));
 const byExternal=new Map(rows.filter(r=>directoryIds.has(r.external_id)).map(r=>[r.external_id,r]));
 const candidates=new Map(),approvedGroups=new Map();
 for(let i=0;i<entries.length;i++){
  const e=entries[i],d=manifest.decisions[i],k=fieldKey(e.external_id,e.field);
  check(!candidates.has(k)&&FIELDS.includes(e.field)&&e.candidate_sha256===d.candidate_sha256,'DUPLICATE_OR_CHANGED_REVIEW_IDENTITY');
  candidates.set(k,{entry:e,status:d.decision.status,decision:d.decision});
  if(d.decision.status==='approved'){
   const list=approvedGroups.get(e.external_id)??[];list.push(e);approvedGroups.set(e.external_id,list);
  }
 }

 // Check every original priority field, including not-found and deferred fields
 // that never became candidates. No unapproved field may have appeared.
 check(bundle.size===expected.batches&&pins.batches.length===expected.batches&&pins.inventory_sha256===expected.preInventory,'EVIDENCE_BATCH_SCOPE_MISMATCH');
 const seen=new Set(),seenCandidates=new Set();
 const counts={approved:0,rejected:0,deferred:0,not_found:0,research_deferred:0};
 const contactIndex={phone:new Map(),email:new Map()};
 for(const r of rows)for(const f of FIELDS){
  const k=contactKey(f,r[f]);if(k)contactIndex[f].set(k,(contactIndex[f].get(k)??0)+1);
 }
 for(const pin of pins.batches){
  const b=bundle.get(pin.batch);
  check(b&&b.inventory_sha256===expected.preInventory&&b.queue_sha256===pin.queue_sha256&&b.records.length===pin.records&&evidenceHash(b)===pin.evidence_sha256,'EVIDENCE_BATCH_PIN_MISMATCH');
  for(const record of b.records){
   const row=byExternal.get(record.external_id);
   check(row&&row.id===record.id&&row.source==='sourced_company_directory'&&!seen.has(record.external_id),'PRIORITY_IDENTITY_MISMATCH');
   seen.add(record.external_id);const n=notesOf(row);
   for(const f of FIELDS){
    const finding=record[f],k=fieldKey(record.external_id,f),candidate=candidates.get(k);
    if(finding.status==='found'){
     check(candidate&&candidate.entry.id===record.id&&candidate.entry.batch===pin.batch&&candidate.entry.value===finding.value&&
      candidate.entry.source_url===finding.source_url&&candidate.entry.checked_on===finding.checked_on&&candidate.entry.published_text===finding.published_text&&finding.organization_contact===true,
      'CANDIDATE_EVIDENCE_MISMATCH');seenCandidates.add(k);
    }else check(!candidate&&['not_found','deferred'].includes(finding.status),'UNEXPECTED_RESEARCH_STATUS');
    if(candidate?.status==='approved'){
     const value=normalized(candidate.entry);
     check(row[f]===value&&n.field_sources[f]===candidate.entry.source_url,'COMMITTED_VALUE_OR_SOURCE_MISMATCH');
     check(contactIndex[f].get(contactKey(f,value))===1,'APPROVED_CONTACT_COLLISION');
     counts.approved++;
    }else{
     check(row[f]===null&&!own(n.field_sources,f),'UNAPPROVED_PRIORITY_FIELD_POPULATED');
     counts[candidate?candidate.status:finding.status==='not_found'?'not_found':'research_deferred']++;
    }
   }
  }
 }
 check(seen.size===expected.priorityRecords&&seenCandidates.size===entries.length&&counts.approved===expected.approved&&counts.rejected===expected.rejected&&counts.deferred===expected.deferred&&
  Object.values(counts).reduce((n,v)=>n+v,0)===2*expected.priorityRecords,'PRIORITY_FIELD_RECONCILIATION_FAILED');

 // Audit every directory row for exactly one last Phase 5C.5 history entry on
 // each approved resource; no such entry is permitted on any other resource.
 const stamps=new Set(),historyFingerprints=[],byCategory={};
 for(const {profile:p,category} of deps.items){
  const row=byExternal.get(p.external_id),n=notesOf(row),history=historyOf(n);
  const committed=history.filter(h=>h?.batch===BATCH),group=approvedGroups.get(p.external_id);
  if(!group){check(committed.length===0,'UNEXPECTED_PHASE5C5_HISTORY');continue;}
  check(committed.length===1&&history.at(-1)===committed[0],'MISSING_OR_DUPLICATE_PHASE5C5_HISTORY');
  const h=committed[0];
  check(typeof h.xid==='string'&&/^\d+$/.test(h.xid)&&h.xid===row.version&&isoStamp(h.at)&&typeof row.updated==='string'&&row.updated.length>0,'COMMITTED_TRANSACTION_STAMP_MISMATCH');
  const wanted={batch:BATCH,action:'fill',vendor_id:String(row.id),plan_sha256:expected.plan,approval_manifest_sha256:expected.approval,
   reconciliation_sha256:expected.reconciliation,xid:h.xid,at:h.at,fields:exactHistoryFields(group)};
  check(equal(h,wanted)&&n.contact_delivery_verified===false&&n.fec_identity_status==='not_linked','COMMITTED_HISTORY_MISMATCH');
  for(const e of group){
   const d=candidates.get(fieldKey(e.external_id,e.field)).decision;
   check(h.at.slice(0,10)>=e.checked_on&&h.at.slice(0,10)>=d.reviewed_on,'HISTORY_PREDATES_REVIEW');
  }
  stamps.add(JSON.stringify([h.xid,h.at]));historyFingerprints.push([p.external_id,sha(h)]);
  const c=byCategory[category]??={vendors:0,phone:0,email:0,both:0};c.vendors++;
  for(const e of group)c[e.field]++;
  if(group.length===2)c.both++;
 }
 check(stamps.size===1&&historyFingerprints.length===expected.vendors&&approvedGroups.size===expected.vendors,'PHASE5C5_HISTORY_COUNT_OR_STAMP_MISMATCH');
 for(const category of Object.keys(a.by_category)){
  const c=byCategory[category]??={vendors:0,phone:0,email:0,both:0};
  check(c.phone+c.email=== (approval.by_category[category]?.approved??0),'CATEGORY_APPROVAL_RECONCILIATION_FAILED');
 }
 const coverageByCategory=Object.fromEntries(Object.entries(a.by_category).map(([k,v])=>[k,metrics(v)]));
 const coverageByCohort=Object.fromEntries(Object.entries(a.by_cohort).map(([k,v])=>[k,metrics(v)]));
 const historyHash=sha(historyFingerprints.sort((x,y)=>x[0]<y[0]?-1:x[0]>y[0]?1:0));
 const auditHash=sha({version:1,phase:'5C.6',inventory_sha256:expected.inventory,all_scanned_rows_sha256:expected.rows,approval_manifest_sha256:expected.approval,
  plan_sha256:expected.plan,history_sha256:historyHash,coverage,coverageByCategory,coverageByCohort,byCategory,counts});
 return {ok:true,phase:'5C.6',mode:'read only; independent post-commit audit',status:'committed_snapshot_verified',
  prior_commit_reported:true,post_commit_baseline_verified:true,inventory_sha256:expected.inventory,all_scanned_rows_sha256:expected.rows,
  before_inventory_sha256:expected.preInventory,before_all_scanned_rows_sha256:expected.preRows,
  approval_manifest_sha256:expected.approval,review_queue_sha256:expected.reviewQueue,reconciliation_sha256:expected.reconciliation,plan_sha256:expected.plan,
  approval_manifest_validated:true,batches_revalidated:expected.batches,candidates_verified:entries.length,
  priority_records_verified:seen.size,priority_fields_verified:2*seen.size,approved_fields_verified:counts.approved,approved_vendors_verified:approvedGroups.size,
  phone_fields_verified:approval.approved_phone,email_fields_verified:approval.approved_email,both_fields_vendors_verified:approval.approved_both,
  unapproved_priority_fields_still_null:2*seen.size-counts.approved,priority_field_dispositions:counts,
  rejected_fields_still_null:counts.rejected,deferred_review_fields_still_null:counts.deferred,
  history_entries_verified:historyFingerprints.length,single_transaction_history_verified:true,history_sha256:historyHash,
  resources_preserved:coverage.total,total_vendor_rows_scanned:rows.length,excluded_rows:a.scope.non_manifest_rows_excluded,
  approved_contact_collisions:0,shared_directory_contact_groups:a.shared_contact_groups,research_holds:a.coverage.research_holds,
  coverage:metrics(a.coverage),by_category:coverageByCategory,by_cohort:coverageByCohort,approved_improvements_by_category:byCategory,
  prior_coverage:{total:1000,phone:801,email:576,both:493,neither:116,at_least_one:884},
  improvements:{phone:approval.approved_phone,email:approval.approved_email,both:approval.approved_both,at_least_one:approval.approved_vendors},
  remaining_missing_contact_fields:coverage.missing_phone+coverage.missing_email,
  prior_application_reported_protected_vendor_columns_unchanged:true,independent_full_column_prepost_audit:false,independent_fec_or_opportunity_table_audit:false,
  audit_sha256:auditHash,authorized_to_write:false,fields_written:0,existing_records_changed:0,records_inserted:0,external_requests:0,
  evidence_externally_verified:false,source_quality_independently_verified:false,contact_delivery_verified:false,outreach_authorized:false,database_connections:1};
}
export async function run(client,deps,entries,manifest,bundle,pins,expected=PRODUCTION_POST,now){
 let open=false;
 try{
  await client.query(SQL.begin);open=true;
  for(const q of [SQL.statement,SQL.lock,SQL.idle,SQL.timezone])await client.query(q);
  const cols=(await client.query(SQL.schema)).rows.map(c=>c.column_name);
  check(REQUIRED.every(c=>cols.includes(c))&&!cols.some(c=>['firm_id','tenant_id','workspace_id'].includes(c)),'UNEXPECTED_VENDOR_SCHEMA');
  const rows=(await client.query(SQL.inventory)).rows;
  const r=auditCommitted(deps,rows,entries,manifest,bundle,pins,expected,now);
  await client.query(SQL.rollback);open=false;return r;
 }catch(e){if(open)try{await client.query(SQL.rollback);}catch{throw new Stop('READ_ONLY_ROLLBACK_UNCONFIRMED');}throw e;}
}
async function main(){
 const args=process.argv.slice(2);
 if(args.length===1&&args[0]==='--help'){
  console.log('Phase 5C.6: node scripts/contact-enrichment/audit5c6.mjs --evidence-dir=PATH --manifest=JSON (read-only)');return;
 }
 const o=options(args),pins=loadPins(),bundle=loadEvidence(o.directory,pins),deps=repositoryDependencies();
 const entries=buildQueue(bundle,pins,deps),manifest=readReview(o.manifest);productionApproval(entries,manifest);
 const db=await import('../../db/pool.js'),pool=db.pool??db.default?.pool??db.default;
 let client;
 try{client=await pool.connect();console.log(JSON.stringify(await run(client,deps,entries,manifest,bundle,pins),null,2));}
 finally{try{client?.release(true);}finally{await pool.end();}}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
 main().catch(e=>{
  const code=typeof e.code==='string'&&/^[A-Z0-9_]+$/.test(e.code)?e.code:'VALIDATION_FAILED';
  console.error('Phase 5C.6 stopped. Code '+code+'. Read-only audit. Do not reapply 5C.5 or bypass the post-commit pins.');
  process.exitCode=1;
 });
