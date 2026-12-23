/**
 * Phase 5B: read-only global vendor directory coverage after Batch 94.
 * No enrichment, website requests, delivery checks, mutations or approval hashes.
 */
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isIP} from 'node:net';

export const BASELINE_SHA256='64e8cdfec813a4065b79675547c3ae812eb09fe26b08091dbc4ba97d1517f861';
export const EXPECTED_COUNTS=Object.freeze({mail:304,consultants:305,businesses:169,organizations:222});
export const HISTORICAL_PHASE4=Object.freeze({total:773,phone:575,email:394,both:312,neither:116});
export const CATEGORIES=Object.freeze(Object.keys(EXPECTED_COUNTS));
export const SCOPES=Object.freeze(['neither','missing-phone','missing-email','incomplete','review','website-review','shared-contact','all']);
const SOURCE='sourced_company_directory',MAX_ROWS=10000;
class AuditStop extends Error {}
const check=(condition,message)=>{if(!condition)throw new AuditStop(message);};
const sha=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const present=v=>typeof v==='string'&&v.trim()!=='';
const json=url=>JSON.parse(readFileSync(url,'utf8').replace(/^\uFEFF/,''));

export function options(args){
  const opts={summary:true,scope:'incomplete',category:'all'};
  const seen=new Set();
  for(const arg of args){
    const key=arg.split('=')[0];
    check(!seen.has(key),'Duplicate option: '+key);seen.add(key);
    if(arg==='--summary')opts.summary=true;
    else if(arg.startsWith('--scope=')&&SCOPES.includes(arg.slice(8)))opts.scope=arg.slice(8);
    else if(arg.startsWith('--category=')&&['all',...CATEGORIES].includes(arg.slice(11)))opts.category=arg.slice(11);
    else throw new AuditStop('Unsupported option. This is a read-only audit. Use --help.');
  }
  if(!seen.has('--summary')&&(seen.has('--scope')||seen.has('--category')))opts.summary=false;
  return opts;
}

export function publicStartingUrl(value){
  if(!present(value)||/[\x00-\x20\x7f]/.test(value.trim()))return null;
  try{
    const u=new URL(value.trim()),h=u.hostname.toLowerCase();
    if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.port||
       isIP(h.replace(/^\[|\]$/g,''))||!h.includes('.')||/\.$/.test(h)||
       /\.(local|localhost|internal|test|invalid|example|onion|lan|home|corp|private)$/.test(h)||
       /^(?:www\.)?example\.(?:com|net|org)$/.test(h))return null;
    u.search='';u.hash='';return u.href;
  }catch{return null;}
}
function emailKey(value){
  if(!present(value))return null;
  const v=value.trim();
  // Conservative syntax only, not mailbox validation.
  return /^[^\s@<>?,;]+@[^\s@<>?,;]+\.[^\s@<>?,;]+$/.test(v)&&v.length<=254?v.toLowerCase():null;
}
function phoneKey(value){
  if(!present(value))return null;
  let v=value.trim();
  // Documented legacy toll-free vanity number in the directory.
  if(/^\s*(?:1[-. ]*)?\(?855\)?[-. ]*WIN[-. ]*VOTE\s*$/i.test(v))return '8559468683';
  // Extensions are not part of the shared main-number key.
  v=v.replace(/\s*(?:ext\.?|x|#)\s*\d{1,8}$/i,'');
  if(!/^\+?[0-9(). -]+$/.test(v))return null;
  const d=v.replace(/\D/g,'').replace(/^1(?=\d{10}$)/,'');
  return d.length>=7&&d.length<=15&&!/^(\d)\1+$/.test(d)?d:null;
}
function contactState(value,keyFn){
  if(value===null)return 'missing_null';
  if(!present(value))return 'blank';
  return keyFn(value)?'present_format_ok':'present_format_review';
}

export function validateBaseline(config,manifests){
  check(sha(config)===BASELINE_SHA256,'Phase 5B baseline configuration changed. Review required.');
  check(Array.isArray(manifests)&&manifests.length===28,'Expected all 28 reviewed manifests.');
  const items=[],ids=new Set(),counts=Object.fromEntries(CATEGORIES.map(c=>[c,0])),businessIds=new Set();
  for(const [i,pin] of config.manifests.entries()){
    const m=manifests[i];
    check(m&&sha(m)===pin.sha256&&m.source===SOURCE&&m.profiles.length===pin.count,
      'Reviewed manifest changed: Batch '+pin.batch);
    for(const p of m.profiles){
      check(typeof p.external_id==='string'&&p.external_id&&!ids.has(p.external_id),'Invalid or duplicate baseline identity.');
      ids.add(p.external_id);
      const type=p.entity_type??'business';
      check(['business','political_committee','website_identified_organization'].includes(type),'Unsupported baseline profile type.');
      const category=type==='business'?config.businessCategories[p.external_id]:'organizations';
      check(CATEGORIES.includes(category),'Unclassified baseline identity: '+p.external_id);
      if(type==='business'){
        check(category!=='organizations','Business category mismatch.');
        businessIds.add(p.external_id);
      }else check(!Object.hasOwn(config.businessCategories,p.external_id),'Organization in business mapping.');
      counts[category]++;
      items.push({profile:p,batch:pin.batch,category});
    }
  }
  check(items.length===1000&&CATEGORIES.every(c=>counts[c]===EXPECTED_COUNTS[c]),'Baseline totals do not reconcile.');
  check(Object.keys(config.businessCategories).length===businessIds.size&&Object.keys(config.businessCategories).every(k=>businessIds.has(k)),
    'Category map contains unexpected identities.');
  return {config,items};
}
export function repositoryDependencies(){
  const config=json(new URL('./coverage5b-baseline.json',import.meta.url));
  // Check the pin before using any paths in the configuration.
  check(sha(config)===BASELINE_SHA256,'Phase 5B baseline configuration changed. Review required.');
  const manifests=config.manifests.map(pin=>json(new URL('../../data/'+pin.file,import.meta.url)));
  return validateBaseline(config,manifests);
}

function websiteStatus(row,p){
  if(!present(row.website))return 'missing';
  if(!publicStartingUrl(row.website))return 'invalid_or_nonpublic';
  if(row.website!==p.website)return 'differs_from_manifest';
  return 'manifest_match_unverified';
}
function metadataReasons(row,p,states){
  let n;
  try{n=JSON.parse(row.notes_text);}catch{return ['metadata_unreadable'];}
  if(!object(n)||!object(n.field_sources))return ['metadata_malformed'];
  const reasons=[];
  if(n.directory_profile!==p.external_id||n.fec_identity_status!=='not_linked'||
     (n.entity_type??'business')!==(p.entity_type??'business')||
     !['source_url','committee_id','identity_basis','identity_source_url','contact_purpose'].every(k=>n[k]===p[k]))
    reasons.push('metadata_identity_mismatch');
  if(n.field_sources.website!==p.field_sources?.website||!publicStartingUrl(n.field_sources.website))
    reasons.push('website_provenance_mismatch');
  if(n.contact_delivery_verified!==false)reasons.push('contact_verification_metadata_changed');
  for(const field of ['phone','email']){
    if(states[field]==='missing_null'||states[field]==='blank'){
      if(Object.hasOwn(n.field_sources,field)||present(p[field]))reasons.push(field+'_missing_with_prior_evidence');
    }else if(!publicStartingUrl(n.field_sources[field]))reasons.push(field+'_provenance_missing_or_invalid');
  }
  return reasons;
}
function metrics(){
  return {total:0,phone:0,email:0,both:0,neither:0,phone_only:0,email_only:0,missing_phone:0,missing_email:0,incomplete:0,
    phone_null:0,email_null:0,phone_blank:0,email_blank:0,phone_format_ok:0,email_format_ok:0,phone_format_review:0,email_format_review:0,
    both_format_ok:0,neither_format_ok:0,website_present:0,website_missing:0,website_invalid_or_nonpublic:0,website_differs_from_manifest:0,
    website_manifest_match_unverified:0,website_needs_review:0,research_holds:0,shared_phone_records:0,shared_email_records:0,
    research_ready_records:0,research_ready_phone_null:0,research_ready_email_null:0,no_contact_research_ready:0};
}
function add(m,r){
  const p=r.phone_state.startsWith('present_'),e=r.email_state.startsWith('present_');
  const po=r.phone_state==='present_format_ok',eo=r.email_state==='present_format_ok';
  m.total++;m.phone+=+p;m.email+=+e;m.both+=+(p&&e);m.neither+=+(!p&&!e);m.phone_only+=+(p&&!e);m.email_only+=+(!p&&e);
  m.missing_phone+=+!p;m.missing_email+=+!e;m.incomplete+=+(!p||!e);
  for(const f of ['phone','email']){
    const s=r[f+'_state'];if(s==='missing_null')m[f+'_null']++;
    else if(s==='blank')m[f+'_blank']++;
    else if(s==='present_format_ok')m[f+'_format_ok']++;
    else m[f+'_format_review']++;
  }
  m.both_format_ok+=+(po&&eo);m.neither_format_ok+=+(!po&&!eo);
  m['website_'+r.website.status]++;m.website_present+=+(r.website.status!=='missing');
  m.website_needs_review+=+(r.website.status!=='manifest_match_unverified');
  m.research_holds+=+(r.hold_reasons.length>0);
  m.shared_phone_records+=+r.shared_contact.phone;m.shared_email_records+=+r.shared_contact.email;
  const ready=r.research_status==='ready_for_manual_research';
  m.research_ready_records+=+ready;
  m.research_ready_phone_null+=+(ready&&r.phone_state==='missing_null');
  m.research_ready_email_null+=+(ready&&r.email_state==='missing_null');
  m.no_contact_research_ready+=+(ready&&!p&&!e);
}
function finish(m){
  check(m.total===m.both+m.neither+m.phone_only+m.email_only&&
    m.phone===m.phone_only+m.both&&m.email===m.email_only+m.both&&
    m.total===m.phone+m.missing_phone&&m.total===m.email+m.missing_email&&
    m.missing_phone===m.phone_null+m.phone_blank&&m.missing_email===m.email_null+m.email_blank&&
    m.phone===m.phone_format_ok+m.phone_format_review&&m.email===m.email_format_ok+m.email_format_review&&
    m.incomplete===m.total-m.both&&m.website_present+m.website_missing===m.total&&
    m.website_present===m.website_manifest_match_unverified+m.website_invalid_or_nonpublic+m.website_differs_from_manifest&&
    m.website_needs_review===m.total-m.website_manifest_match_unverified,'Coverage reconciliation failed.');
  return {...m,coverage_pct:Object.fromEntries(['phone','email','both','neither','phone_format_ok','email_format_ok','both_format_ok','website_present'].map(k=>[k,m.total?Number((m[k]*100/m.total).toFixed(2)):null]))};
}
function matches(r,scope){
  switch(scope){
    case 'all':return true;
    case 'neither':return !r.phone_state.startsWith('present_')&&!r.email_state.startsWith('present_');
    case 'missing-phone':return !r.phone_state.startsWith('present_');
    case 'missing-email':return !r.email_state.startsWith('present_');
    case 'incomplete':return !r.phone_state.startsWith('present_')||!r.email_state.startsWith('present_');
    case 'review':return r.hold_reasons.length>0;
    case 'website-review':return r.website.status!=='manifest_match_unverified';
    case 'shared-contact':return r.shared_contact.phone||r.shared_contact.email;
    default:throw new AuditStop('Unknown scope.');
  }
}

export function buildAudit({config,items},rows,opts=options([])){
  check(Array.isArray(rows)&&rows.length<=MAX_ROWS,'Vendor inventory exceeds safety limit.');
  const byExternal=new Map(),ids=new Set(),expected=new Set(items.map(x=>x.profile.external_id));
  check(items.length===1000&&expected.size===1000,'Expected exactly 1,000 unique baseline identities.');
  let unexpected=0;
  for(const row of rows){
    check(row.id!=null&&!ids.has(String(row.id)),'Duplicate or missing vendor ID.');
    ids.add(String(row.id));
    if(row.source===SOURCE&&!expected.has(row.external_id))unexpected++;
    if(expected.has(row.external_id)){
      check(!byExternal.has(row.external_id),'Directory identity ambiguous: '+row.external_id);
      byExternal.set(row.external_id,row);
    }
  }
  check(unexpected===0,'Unexpected sourced directory rows: '+unexpected+'. Rebase or review first.');
  const all=[],fingerprint=[],phoneGroups=new Map(),emailGroups=new Map();
  const group=(map,key,r)=>{if(key){const members=map.get(key)??[];members.push(r);map.set(key,members);}};
  for(const {profile:p,batch,category} of items){
    const row=byExternal.get(p.external_id);
    check(row,'Directory identity missing: '+p.external_id);
    check(row.source===SOURCE,'Directory source mismatch: '+p.external_id);
    check([row.website,row.phone,row.email].every(v=>v===null||typeof v==='string'),'Unexpected contact column type: '+p.external_id);
    const states={phone:contactState(row.phone,phoneKey),email:contactState(row.email,emailKey)};
    const status=websiteStatus(row,p);
    const reasons=metadataReasons(row,p,states);
    if(row.name!==p.name||row.vendor_name!==p.name||row.category!==(p.category??'Political services'))reasons.push('directory_identity_drift');
    if(status!=='manifest_match_unverified')reasons.push('website_requires_identity_review');
    for(const f of ['phone','email']){
      if(states[f]==='blank')reasons.push(f+'_blank_non_null');
      if(states[f]==='present_format_review')reasons.push(f+'_format_review');
    }
    const r={id:row.id,external_id:p.external_id,name:p.name,batch,category,
      phone_state:states.phone,email_state:states.email,
      website:{status,starting_url:publicStartingUrl(p.website),recorded_source_url:publicStartingUrl(p.field_sources?.website),externally_verified:false},
      hold_reasons:reasons,shared_contact:{phone:false,email:false}};
    all.push(r);group(phoneGroups,phoneKey(row.phone),r);group(emailGroups,emailKey(row.email),r);
    fingerprint.push([p.external_id,String(row.id),row.source,row.name,row.vendor_name,row.category,row.website,row.phone,row.email,row.notes_text,row.updated,row.version]);
  }
  const mark=(groups,field)=>{
    let count=0;
    for(const members of groups.values())if(members.length>1){
      count++;
      for(const r of members){r.shared_contact[field]=true;r.hold_reasons.push('shared_'+field+'_review');}
    }
    return count;
  };
  const shared_contact_groups={phone:mark(phoneGroups,'phone'),email:mark(emailGroups,'email')};
  const total=metrics(),byCategory=Object.fromEntries(CATEGORIES.map(c=>[c,metrics()]));
  const cohorts={batch67:metrics(),batches68_80:metrics(),batches81_93:metrics(),batch94:metrics()};
  const heldReasons={};
  for(const r of all){
    const p=r.phone_state==='missing_null',e=r.email_state==='missing_null';
    r.research_status=r.hold_reasons.length?'review_required':p||e?'ready_for_manual_research':'no_null_contact_gap';
    r.priority=r.hold_reasons.length?'review_hold':p&&e?'P1_both_missing':p||e?'P2_one_missing':'complete';
    for(const why of r.hold_reasons)heldReasons[why]=(heldReasons[why]??0)+1;
    add(total,r);add(byCategory[r.category],r);
    add(cohorts[r.batch===67?'batch67':r.batch<=80?'batches68_80':r.batch<=93?'batches81_93':'batch94'],r);
  }
  check(total.total===1000&&CATEGORIES.every(c=>byCategory[c].total===EXPECTED_COUNTS[c]),'Category totals mismatch.');
  for(const k of Object.keys(total)){
    check(Object.values(byCategory).reduce((n,m)=>n+m[k],0)===total[k],'Category coverage mismatch: '+k);
    check(Object.values(cohorts).reduce((n,m)=>n+m[k],0)===total[k],'Cohort coverage mismatch: '+k);
  }
  const legacyDelta=Object.fromEntries(Object.keys(HISTORICAL_PHASE4).map(k=>[k,cohorts.batch67[k]-HISTORICAL_PHASE4[k]]));
  const records=all.filter(r=>(opts.category==='all'||r.category===opts.category)&&matches(r,opts.scope));
  const order={P1_both_missing:0,P2_one_missing:1,review_hold:2,complete:3};
  records.sort((a,b)=>order[a.priority]-order[b.priority]||cmp(a.category,b.category)||cmp(a.external_id,b.external_id));
  return {ok:true,phase:'5B',mode:'read only',policy:'Coverage and review inventory only. No website requests, delivery checks, outreach, or mutations.',
    baseline_sha256:BASELINE_SHA256,manifest_count:28,scope:{directory_source:SOURCE,manifest_records:1000,total_vendor_rows_scanned:rows.length,
      non_manifest_rows_excluded:rows.length-1000,expected_non_directory_rows_at_batch94:2,non_directory_row_delta:rows.length-1002,
      selection:opts.scope,category:opts.category,summary_only:opts.summary},
    coverage:finish(total),by_category:Object.fromEntries(CATEGORIES.map(c=>[c,finish(byCategory[c])])),
    by_cohort:Object.fromEntries(Object.entries(cohorts).map(([c,m])=>[c,finish(m)])),
    historic_phase4_baseline:{...HISTORICAL_PHASE4},batch67_delta_from_phase4:legacyDelta,
    shared_contact_groups,review_reasons:heldReasons,
    selected_records:records.length,selected_research_ready:records.filter(r=>r.research_status==='ready_for_manual_research').length,
    selected_research_holds:records.filter(r=>r.hold_reasons.length>0).length,
    inventory_sha256:sha(['phase5b:v1',BASELINE_SHA256,fingerprint.sort((a,b)=>cmp(a[0],b[0]))]),
    fields_written:0,existing_records_changed:0,opportunities_changed:0,fec_records_changed:0,
    external_requests:0,contact_delivery_verified:false,...(opts.summary?{}:{records})};
}

export const SQL=Object.freeze({
  begin:'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
  statement:"SET LOCAL statement_timeout='15s'",
  lock:"SET LOCAL lock_timeout='2s'",
  idle:"SET LOCAL idle_in_transaction_session_timeout='30s'",
  timezone:"SET LOCAL TIME ZONE 'UTC'",
  schema:"SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='vendors'",
  inventory:`SELECT id,external_id,source,vendor_name,name,website,email,phone,category,
    notes::text AS notes_text, updated_at::text AS updated,xmin::text AS version
    FROM public.vendors ORDER BY id LIMIT 10001`,
  rollback:'ROLLBACK'
});
const REQUIRED=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'];
export async function run(client,args,deps){
  const opts=options(args);
  let open=false;
  try{
    await client.query(SQL.begin);open=true;
    for(const q of [SQL.statement,SQL.lock,SQL.idle,SQL.timezone])await client.query(q);
    const cols=(await client.query(SQL.schema)).rows.map(c=>c.column_name);
    check(REQUIRED.every(c=>cols.includes(c))&&!cols.some(c=>['firm_id','tenant_id','workspace_id'].includes(c)),
      'Unexpected vendor schema or tenant scope. Audit stopped.');
    const rows=(await client.query(SQL.inventory)).rows;
    const report=buildAudit(deps,rows,opts);
    await client.query(SQL.rollback);open=false;
    return report;
  }catch(err){
    if(open)try{await client.query(SQL.rollback);}catch{}
    throw err;
  }
}
async function main(){
  const args=process.argv.slice(2);
  if(args.length===1&&args[0]==='--help'){
    console.log('Phase 5B read-only audit: node scripts/contact-enrichment/coverage5b.mjs [--summary] [--scope='+SCOPES.join('|')+'] [--category=all|'+CATEGORIES.join('|')+']');
    console.log('Default: summary of all 1,000 profiles. Scope/category without --summary prints selected records. No write flags.');
    return;
  }
  options(args);
  const deps=repositoryDependencies();
  const db=await import('../../db/pool.js');
  const pool=db.pool??db.default?.pool??db.default;
  let client;
  try{client=await pool.connect();console.log(JSON.stringify(await run(client,args,deps),null,2));}
  finally{try{client?.release(true);}finally{await pool.end();}}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  main().catch(e=>{
    console.error(e instanceof AuditStop?e.message:'Phase 5B failed. Code '+(/^[A-Z0-9_]+$/.test(e.code??'')?e.code:'unknown'));
    process.exitCode=1;
  });
}
