import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {isIP} from 'node:net';

export const CATEGORIES = Object.freeze(['mail','consultants','businesses','organizations']);
export const SCOPES = Object.freeze(['neither','missing-phone','missing-email','incomplete']);
export const PHASE4_BASELINE = Object.freeze({total:773,phone:575,email:394,both:312,neither:116});
const MAX_ROWS=10000;
class Stop extends Error {}
const check=(ok,message)=>{if(!ok)throw new Stop(message);};
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const nonempty=v=>typeof v==='string'&&v.trim().length>0;
const state=v=>v===null?'missing_null':!nonempty(v)?'blank':'present';
const empty=()=>({total:0,phone:0,email:0,both:0,neither:0,phone_only:0,email_only:0,missing_phone:0,missing_email:0,incomplete:0,website_missing:0,website_needs_review:0,no_contact_website_missing:0,no_contact_website_needs_review:0,research_holds:0,priority_research_holds:0});
const cmp=(a,b)=>a<b?-1:a>b?1:0;

export function options(args){
  const out={scope:'neither',category:'all',summary:false};
  const seen=new Set();
  for(const arg of args){
    const key=arg.split('=')[0];
    check(!seen.has(key),'Duplicate option: '+key);
    seen.add(key);
    if(arg==='--summary')out.summary=true;
    else if(arg.startsWith('--scope=')&&SCOPES.includes(arg.slice(8)))out.scope=arg.slice(8);
    else if(arg.startsWith('--category=')&&['all',...CATEGORIES].includes(arg.slice(11)))out.category=arg.slice(11);
    else throw new Stop('Unsupported option. Inventory is read-only. Use --help.');
  }
  return out;
}

// This is only a public-looking research starting URL, NOT proof of ownership,
// reachability, current accuracy, or permission to contact. No URLs are fetched.
export function publicStartingUrl(value){
  if(!nonempty(value)||/[\x00-\x20\x7f]/.test(value.trim()))return null;
  try{
    const u=new URL(value.trim());
    const h=u.hostname.toLowerCase();
    if(!['http:','https:'].includes(u.protocol)||u.username||u.password||
       u.port||isIP(h.replace(/^\[|\]$/g,''))||!h.includes('.')||
       /\.$/.test(h)||/\.(local|localhost|internal|test|invalid|example|onion|lan|home|corp|private)$/.test(h))
      return null;
    u.search='';u.hash='';
    return u.href;
  }catch{return null;}
}
function isObject(v){return v!==null&&typeof v==='object'&&!Array.isArray(v);}
function metadataHolds(row,p){
  let n;
  try{n=JSON.parse(row.notes_text);}catch{return ['metadata_unreadable'];}
  if(!isObject(n)||!isObject(n.field_sources))return ['metadata_malformed'];
  const same=['source_url','committee_id','identity_basis','identity_source_url','contact_purpose']
    .every(k=>n[k]===p[k]);
  const reasons=[];
  if(n.directory_profile!==p.external_id||!same||
     (n.entity_type??'business')!==(p.entity_type??'business')||
     n.fec_identity_status!=='not_linked')reasons.push('metadata_identity_mismatch');
  if(n.field_sources.website!==p.field_sources?.website)reasons.push('website_provenance_mismatch');
  if(n.contact_delivery_verified!==false)reasons.push('contact_verification_metadata_changed');
  if(state(row.phone)!=='present'&&Object.hasOwn(n.field_sources,'phone'))reasons.push('missing_phone_with_prior_source');
  if(state(row.email)!=='present'&&Object.hasOwn(n.field_sources,'email'))reasons.push('missing_email_with_prior_source');
  return reasons;
}
function websiteInfo(row,p){
  const stored=publicStartingUrl(row.website), manifest=publicStartingUrl(p.website);
  let status;
  if(!nonempty(row.website))status='missing';
  else if(!stored)status='invalid_or_nonpublic';
  else if(!manifest||row.website!==p.website)status='differs_from_manifest';
  else status='manifest_match_unverified';
  return {status,starting_url:manifest,
    recorded_source_url:publicStartingUrl(p.field_sources?.website),
    externally_verified:false};
}
function add(target,r){
  target.total++;
  const p=r.phone_state==='present',e=r.email_state==='present';
  target.phone+=Number(p);target.email+=Number(e);target.both+=Number(p&&e);
  target.neither+=Number(!p&&!e);target.phone_only+=Number(p&&!e);target.email_only+=Number(!p&&e);
  target.missing_phone+=Number(!p);target.missing_email+=Number(!e);target.incomplete+=Number(!p||!e);
  target.website_missing+=Number(r.website.status==='missing');
  target.website_needs_review+=Number(r.website.status!=='manifest_match_unverified');
  target.no_contact_website_missing+=Number(!p&&!e&&r.website.status==='missing');
  target.no_contact_website_needs_review+=Number(!p&&!e&&r.website.status!=='manifest_match_unverified');
  target.research_holds+=Number(r.hold_reasons.length>0);
  target.priority_research_holds+=Number(!p&&!e&&r.hold_reasons.length>0);
}
function selected(r,scope){
  const p=r.phone_state==='present',e=r.email_state==='present';
  switch(scope){
    case 'neither':return !p&&!e;
    case 'missing-phone':return !p;
    case 'missing-email':return !e;
    case 'incomplete':return !p||!e;
    default:throw new Stop('Unknown scope.');
  }
}
export function buildInventory({m,businessCategories,rows,auditSummary},opts){
  check(Array.isArray(m?.profiles)&&m.profiles.length>0&&nonempty(m.source),'Invalid directory manifest.');
  check(Array.isArray(rows)&&rows.length<=MAX_ROWS,'Inventory exceeds Phase 5A safety limit.');
  const byExternal=new Map(), ids=new Set(), profileIds=new Set();
  for(const r of rows){
    check(r.id!=null&&!ids.has(String(r.id)),'Duplicate or missing vendor ID.');
    ids.add(String(r.id));
    if(r.external_id!=null){const group=byExternal.get(r.external_id)??[];group.push(r);byExternal.set(r.external_id,group);}
  }
  const totals=empty(),by_category=Object.fromEntries(CATEGORIES.map(c=>[c,empty()]));
  const all=[],fingerprint=[];
  for(const p of m.profiles){
    check(nonempty(p.external_id)&&!profileIds.has(p.external_id),'Invalid or duplicate manifest external ID.');
    profileIds.add(p.external_id);
    const matches=byExternal.get(p.external_id)??[];
    check(matches.length===1,'Directory identity absent or ambiguous: '+p.external_id);
    const row=matches[0];
    check(row.source===m.source,'Directory source mismatch: '+p.external_id);
    const category=p.entity_type&&p.entity_type!=='business'?'organizations':businessCategories[p.external_id];
    check(CATEGORIES.includes(category),'Unknown manifest category: '+p.external_id);
    check([row.phone,row.email,row.website].every(v=>v===null||typeof v==='string'),'Unexpected contact column type: '+p.external_id);
    const hold_reasons=metadataHolds(row,p);
    if(row.name!==p.name||row.vendor_name!==p.name||row.category!==(p.category||'Political services'))
      hold_reasons.push('directory_identity_drift');
    const website=websiteInfo(row,p);
    if(website.status==='differs_from_manifest'||website.status==='invalid_or_nonpublic')
      hold_reasons.push('website_requires_identity_review');
    if(state(row.phone)==='blank'||state(row.email)==='blank')hold_reasons.push('blank_non_null_contact');
    const r={id:row.id,external_id:p.external_id,name:p.name,category,
      phone_state:state(row.phone),email_state:state(row.email),website,
      hold_reasons,research_status:hold_reasons.length?'identity_or_provenance_review':'research_pending'};
    all.push(r);add(totals,r);add(by_category[category],r);
    fingerprint.push([p.external_id,row.id,row.source,row.name,row.vendor_name,row.category,
      row.website,row.phone,row.email,row.notes_text,row.updated,row.version]);
  }
  check(totals.total===m.profiles.length&&totals.phone+totals.email-totals.both+totals.neither===totals.total,'Coverage reconciliation failed.');
  const coverage=Object.fromEntries(Object.keys(PHASE4_BASELINE).map(k=>[k,totals[k]]));
  check(isObject(auditSummary?.coverage)&&Object.keys(coverage).every(k=>auditSummary.coverage[k]===coverage[k]),
    'Phase 1 audit and Phase 5A coverage disagree. Investigate before research.');
  check(Number.isSafeInteger(auditSummary.held)&&auditSummary.held>=0,'Invalid prior audit hold count.');
  const records=all.filter(r=>(opts.category==='all'||r.category===opts.category)&&selected(r,opts.scope))
    .sort((a,b)=>Number(!!b.hold_reasons.length)-Number(!!a.hold_reasons.length)||cmp(a.category,b.category)||cmp(a.external_id,b.external_id));
  const delta=Object.fromEntries(Object.keys(coverage).map(k=>[k,coverage[k]-PHASE4_BASELINE[k]]));
  const matchesPhase4=Object.values(delta).every(v=>v===0);
  return {phase:'5A',mode:'read only',policy:'Inventory only. No database mutations, website requests, contact verification or messages.',
    scope:{directory_source:m.source,manifest_records:m.profiles.length,total_vendor_rows_scanned:rows.length,
      non_manifest_rows_excluded:rows.length-m.profiles.length,selection:opts.scope,category:opts.category},
    phase4_baseline:{...PHASE4_BASELINE},delta_from_phase4:delta,phase4_baseline_matches:matchesPhase4,
    coverage:totals,by_category,prior_audit_held:auditSummary.held,
    selected_records:records.length,selected_research_holds:records.filter(r=>r.hold_reasons.length).length,
    inventory_sha256:digest(['phase5a:v1',m.source,fingerprint.sort((a,b)=>cmp(a[0],b[0]))]),
    research_gate:!matchesPhase4||auditSummary.held>0||records.some(r=>r.hold_reasons.length)?'review_required':'ready_for_manual_research',
    fields_written:0,...(opts.summary?{}:{records})};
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
const required=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'];
export async function run(client,args,deps){
  const opts=options(args);
  let open=false;
  try{
    await client.query(SQL.begin);open=true;
    for(const q of [SQL.statement,SQL.lock,SQL.idle,SQL.timezone])await client.query(q);
    const columns=(await client.query(SQL.schema)).rows.map(c=>c.column_name);
    check(required.every(c=>columns.includes(c))&&!columns.some(c=>['firm_id','tenant_id','workspace_id'].includes(c)),
      'Unexpected vendors schema or tenant scope. Inventory stopped.');
    const rows=(await client.query(SQL.inventory)).rows;
    check(rows.length<=MAX_ROWS,'Inventory exceeds Phase 5A safety limit.');
    const {m,businessCategories,audit}=deps;
    const auditSummary=audit(m,[],rows).summary;
    const report=buildInventory({m,businessCategories,rows,auditSummary},opts);
    await client.query(SQL.rollback);open=false;
    return report;
  }catch(err){
    if(open)try{await client.query(SQL.rollback);}catch{}
    throw err;
  }
}
export async function repositoryDependencies(){
  const [{inputs},{businessCategories},{audit}]=await Promise.all([
    import('./email4.mjs'),import('./categories.mjs'),import('./engine.mjs')]);
  const {m}=inputs(); // existing manifest validation and Phase 4 hash pin
  check(m.profiles.length===PHASE4_BASELINE.total,'Manifest changed since Phase 4. Review required.');
  return {m,businessCategories,audit};
}
async function main(){
  const args=process.argv.slice(2);
  if(args.length===1&&args[0]==='--help'){
    console.log('Phase 5A read-only inventory: node scripts/contact-enrichment/recovery5a.mjs [--summary] [--scope=neither|missing-phone|missing-email|incomplete] [--category=all|mail|consultants|businesses|organizations]');
    return;
  }
  options(args);
  const deps=await repositoryDependencies();
  const db=await import('../../db/pool.js');
  const pool=db.pool??db.default?.pool??db.default;
  let client;
  try{client=await pool.connect();console.log(JSON.stringify(await run(client,args,deps),null,2));}
  finally{try{client?.release(true);}finally{await pool.end();}}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  main().catch(e=>{
    console.error(e instanceof Stop?e.message:'Phase 5A failed. Code '+(/^[A-Z0-9_]+$/.test(e.code??'')?e.code:'unknown'));
    process.exitCode=1;
  });
}
