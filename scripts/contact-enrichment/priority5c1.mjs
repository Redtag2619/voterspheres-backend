/**
 * Phase 5C.1: exact production-snapshot priority research batches and
 * offline evidence review. No external requests, database writes, outreach,
 * or approval token accepted. A separate apply build must revalidate evidence.
 */
import {createHash} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildAudit,options as auditOptions,repositoryDependencies,SQL,BASELINE_SHA256,publicStartingUrl} from './coverage5b.mjs';

export const PRODUCTION=Object.freeze({
  inventory_sha256:'71f4c27a87834063022ee27c75245d6270fedd56ffa5f2d76f0ffe0b130d6249',
  baseline_sha256:BASELINE_SHA256,
  audit_date:'2026-12-23',
  total:1000,rows:1002,phone:801,email:576,both:493,neither:116,
  categories:Object.freeze({mail:11,consultants:42,businesses:29,organizations:34})
});
const ORDER=['mail','consultants','businesses','organizations'];
const WIDTH=8,MAX_EVIDENCE_BYTES=128*1024;
const REQUIRED=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'];
const FIELD_ORDER=['phone','email'];
const ROLE=/^(?:info|contact|contacts|office|sales|hello|general|inquiries|enquiries|support|service|services|customerservice|customer.service|orders|quotes|quote|sales.inquiries|estimating|admin|administration|reception|frontdesk|team|business|businessdevelopment|media|press|communications|mail|mailroom|connect|help|marketing|booking|bookings|request|requests|questions|contactus|contact.us|operations|accounts|accounting|billing|donations|membership|members|publicaffairs|public.affairs)$/i;
const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const sha=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
class Stop extends Error {}
const check=(v,m)=>{if(!v)throw new Stop(m);};
function keys(v,wanted,where){
  check(obj(v)&&Object.keys(v).length===wanted.length&&wanted.every(k=>Object.hasOwn(v,k)), 'Unexpected fields in '+where);
}
export function options(args){
  const result={batch:null,template:false,evidence:null};
  const seen=new Set();
  for(const arg of args){
    const name=arg.split('=')[0];
    check(!seen.has(name),'Duplicate option: '+name);seen.add(name);
    if(arg==='--summary')continue;
    if(arg==='--template')result.template=true;
    else if(arg.startsWith('--batch=')&&/^(mail|consultants|businesses|organizations)-\d{2}$/.test(arg.slice(8)))result.batch=arg.slice(8);
    else if(arg.startsWith('--evidence=')&&arg.length>11)result.evidence=arg.slice(11);
    else throw new Stop('Unsupported option. Phase 5C.1 is read-only. Use --help.');
  }
  check(!(seen.has('--summary')&&(result.batch||result.template||result.evidence)),'Summary cannot be combined with batch options.');
  check(!(result.template&&result.evidence),'Choose template or evidence preview, not both.');
  check(result.batch||!(result.template||result.evidence),'A batch is required for template and evidence preview.');
  return result;
}
function zeroChanges(){
  return {fields_written:0,existing_records_changed:0,opportunities_changed:0,fec_records_changed:0,external_requests:0,contact_delivery_verified:false};
}
function validateSnapshot(a,pin){
  check(a?.ok===true&&a.phase==='5B'&&a.mode==='read only'&&a.baseline_sha256===pin.baseline_sha256&&a.manifest_count===28,'Incompatible Phase 5B audit.');
  check(a.inventory_sha256===pin.inventory_sha256,'Live inventory fingerprint differs from the reviewed baseline. Stop and request a new reviewed snapshot.');
  const c=a.coverage;
  check(a.scope.manifest_records===pin.total&&a.scope.total_vendor_rows_scanned===pin.rows&&a.scope.non_manifest_rows_excluded===pin.rows-pin.total&&
    a.scope.non_directory_row_delta===0,'Directory scope or excluded-row count changed.');
  for(const k of ['total','phone','email','both','neither'])check(c[k]===pin[k],'Coverage drift: '+k);
  check(c.research_holds===0&&c.website_needs_review===0&&c.shared_phone_records===0&&c.shared_email_records===0&&
    c.phone_blank===0&&c.email_blank===0&&c.phone_format_review===0&&c.email_format_review===0,'Review gate is not clear.');
  check(c.no_contact_research_ready===pin.neither&&a.selected_records===pin.neither&&a.selected_research_ready===pin.neither&&a.selected_research_holds===0&&
    a.records.length===pin.neither,'Priority queue count or eligibility changed.');
  check(a.records.every(r=>r.priority==='P1_both_missing'&&r.phone_state==='missing_null'&&r.email_state==='missing_null'&&
    r.research_status==='ready_for_manual_research'&&r.hold_reasons.length===0&&r.website.status==='manifest_match_unverified'&&
    r.website.externally_verified===false&&typeof r.website.starting_url==='string'&&publicStartingUrl(r.website.starting_url)===r.website.starting_url&&
    ORDER.includes(r.category)&&!r.shared_contact.phone&&!r.shared_contact.email&&r.batch===67),'Unexpected identity or contact eligibility in priority queue.');
  check(new Set(a.records.map(r=>r.external_id)).size===pin.neither&&new Set(a.records.map(r=>String(r.id))).size===pin.neither,'Duplicate priority identity.');
  for(const k of ORDER)check(a.by_category[k].neither===pin.categories[k]&&a.records.filter(r=>r.category===k).length===pin.categories[k],'Category priority count changed: '+k);
}
export function batches(a,pin=PRODUCTION){
  validateSnapshot(a,pin);
  const list=[];
  for(const category of ORDER){
    const rs=a.records.filter(r=>r.category===category).sort((a,b)=>cmp(a.external_id,b.external_id));
    for(let i=0;i<rs.length;i+=WIDTH){
      const batch=category+'-'+String(1+i/WIDTH).padStart(2,'0');
      const records=rs.slice(i,i+WIDTH).map(r=>({id:r.id,external_id:r.external_id,name:r.name,category:r.category,website:r.website.starting_url,source_url:r.website.recorded_source_url,phone_state:r.phone_state,email_state:r.email_state}));
      list.push({batch,category,count:records.length,queue_sha256:sha(['phase5c1-queue-v1',pin.inventory_sha256,batch,records]),records});
    }
  }
  check(list.reduce((s,x)=>s+x.count,0)===pin.neither,'Priority batch count reconciliation failed.');
  return list;
}
export function templateFor(batch,pin=PRODUCTION){
  const finding=()=>({status:'pending',value:null,source_url:null,checked_on:null,published_text:null,organization_contact:false});
  return {version:1,phase:'5C.1',inventory_sha256:pin.inventory_sha256,batch:batch.batch,queue_sha256:batch.queue_sha256,
    records:batch.records.map(r=>({id:r.id,external_id:r.external_id,phone:finding(),email:finding()}))};
}
function emailKey(v){
  if(typeof v!=='string')return null;
  const s=v.trim().toLowerCase();
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/.test(s)&&s.length<=254&&!s.includes('..')?s:null;
}
function phoneKey(v){
  if(typeof v!=='string')return null;
  if(/^\s*(?:1[-. ]*)?\(?855\)?[-. ]*WIN[-. ]*VOTE\s*$/i.test(v))return '8559468683';
  const s=v.trim().replace(/\s*(?:ext\.?|x|#)\s*\d{1,8}$/i,'');
  if(!/^\+?[0-9(). -]+$/.test(s))return null;
  const d=s.replace(/\D/g,'').replace(/^1(?=\d{10}$)/,'');
  return d.length>=7&&d.length<=15&&!/^(\d)\1+$/.test(d)?d:null;
}
const host=u=>new URL(u).hostname.toLowerCase().replace(/^www\./,'');
function validateFinding(f,field,r,pin,now){
  const where=r.external_id+' '+field;
  keys(f,['status','value','source_url','checked_on','published_text','organization_contact'],where);
  check(['pending','not_found','deferred','found'].includes(f.status),'Unrecognized finding status: '+where);
  if(f.status!=='found'){
    check(f.value===null&&f.source_url===null&&f.checked_on===null&&f.published_text===null&&f.organization_contact===false,'Non-found finding must retain empty evidence: '+where);
    return null;
  }
  check(f.organization_contact===true,'Only manually confirmed public organization-level contacts allowed: '+where);
  check(typeof f.value==='string'&&f.value.trim()===f.value&&f.value.length>0&&f.value.length<=254,'Invalid published value: '+where);
  let key;
  if(field==='email'){
    key=emailKey(f.value);
    check(key&&ROLE.test(key.split('@')[0]),'Only generic organizational inboxes allowed; hold personal or unusual addresses: '+where);
  }else{
    key=phoneKey(f.value);
    check(key&&/^[2-9]\d{2}[2-9]\d{6}$/.test(key)&&!/(?:ext\.?|x|#)/i.test(f.value)&&/^\+?[0-9(). -]+$/.test(f.value),
      'Only plain US organization phone numbers accepted; hold other formats: '+where);
  }
  const url=publicStartingUrl(f.source_url);
  check(typeof f.source_url==='string'&&url&&url===f.source_url&&new URL(url).protocol==='https:'&&host(url)===host(r.website),
    'Source must be an HTTPS page on the reviewed site, exact URL, no query, fragment or redirect assumption: '+where);
  check(typeof f.checked_on==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(f.checked_on),'Invalid checked_on date: '+where);
  const date=new Date(f.checked_on+'T00:00:00Z');
  check(!Number.isNaN(+date)&&date.toISOString().slice(0,10)===f.checked_on&&f.checked_on>=pin.audit_date&&f.checked_on<=now,'Out-of-window checked_on date: '+where);
  check(typeof f.published_text==='string'&&f.published_text.length<=500&&f.published_text.length>=f.value.length&&
    f.published_text.toLowerCase().includes(f.value.toLowerCase()),'Published evidence must include the exact displayed contact value: '+where);
  return {field,from:null,to:field==='email'?key:key.slice(0,3)+'-'+key.slice(3,6)+'-'+key.slice(6),key,
    source_url:url,checked_on:f.checked_on,published_text:f.published_text,organization_contact:true};
}
export function previewEvidence(a,batch,evidence,rows,pin=PRODUCTION,now=new Date().toISOString().slice(0,10)){
  keys(evidence,['version','phase','inventory_sha256','batch','queue_sha256','records'],'evidence');
  check(evidence.version===1&&evidence.phase==='5C.1'&&evidence.inventory_sha256===pin.inventory_sha256&&evidence.batch===batch.batch&&evidence.queue_sha256===batch.queue_sha256,'Evidence does not match the exact reviewed batch.');
  check(Array.isArray(evidence.records)&&evidence.records.length===batch.records.length,'Evidence must include every batch record exactly once.');
  const input=new Map(),occupied={email:new Set(),phone:new Set()};
  for(const row of rows){
    for(const [f,key] of [['email',emailKey(row.email)],['phone',phoneKey(row.phone)]])if(key)occupied[f].add(key);
  }
  for(const e of evidence.records){
    keys(e,['id','external_id','phone','email'],'evidence record');
    check(typeof e.external_id==='string'&&!input.has(e.external_id),'Unexpected or duplicate evidence identity.');
    input.set(e.external_id,e);
  }
  const proposed=[],statuses={pending:0,not_found:0,deferred:0,found:0},counts={phone:0,email:0,both:0,neither_removed:0};
  const proposedKeys={email:new Set(),phone:new Set()};
  for(const r of batch.records){
    const e=input.get(r.external_id);
    check(e&&e.id===r.id,'Evidence identity does not match reviewed row: '+r.external_id);
    const changes=[];
    for(const field of FIELD_ORDER){
      const change=validateFinding(e[field],field,r,pin,now);statuses[e[field].status]++;
      if(!change)continue;
      check(!occupied[field].has(change.key)&&!proposedKeys[field].has(change.key),'Contact collision requires separate review: '+r.external_id+' '+field);
      proposedKeys[field].add(change.key);
      const {key,...safe}=change;changes.push(safe);counts[field]++;
    }
    if(changes.length){
      counts.neither_removed++;if(changes.length===2)counts.both++;
      proposed.push({id:r.id,external_id:r.external_id,name:r.name,category:r.category,changes});
    }
  }
  const c=a.coverage;
  const projected={total:c.total,phone:c.phone+counts.phone,email:c.email+counts.email,both:c.both+counts.both,neither:c.neither-counts.neither_removed};
  projected.phone_only=projected.phone-projected.both;projected.email_only=projected.email-projected.both;
  projected.missing_phone=projected.total-projected.phone;projected.missing_email=projected.total-projected.email;projected.incomplete=projected.total-projected.both;
  check(projected.total===projected.phone_only+projected.email_only+projected.both+projected.neither,'Projected coverage reconciliation failed.');
  return {mode:'evidence preview',status:'manual_source_review_required',batch:batch.batch,queue_sha256:batch.queue_sha256,
    finding_counts:statuses,vendors_proposed:proposed.length,fields_proposed:counts.phone+counts.email,proposals:proposed,
    current_coverage:{total:c.total,phone:c.phone,email:c.email,both:c.both,neither:c.neither},
    projected_coverage_if_later_approved:projected,
    proposal_sha256:sha(['phase5c1-proposal-v1',pin.inventory_sha256,batch.queue_sha256,proposed,statuses]),
    evidence_externally_verified:false,authorized_to_write:false,...zeroChanges()};
}
export function makeReport(a,rows,opts,pin=PRODUCTION,evidence=null,now){
  const list=batches(a,pin);
  const common={ok:true,phase:'5C.1',mode:'read only',policy:'Manual research planning and evidence review only; no apply or outreach.',inventory_sha256:pin.inventory_sha256,
    baseline_verified:true,priority_records:pin.neither,missing_priority_fields:pin.neither*2,by_category:{...pin.categories},batches:list.length,max_batch_size:WIDTH,
    authorized_to_write:false,...zeroChanges()};
  if(!opts.batch)return {...common,batch_list:list.map(({records,...rest})=>rest)};
  const b=list.find(x=>x.batch===opts.batch);
  check(b,'Unknown priority batch; run --summary.');
  if(opts.evidence)return {...common,...previewEvidence(a,b,evidence,rows,pin,now)};
  if(opts.template)return {...common,batch:b.batch,template:templateFor(b,pin)};
  return {...common,batch:b.batch,category:b.category,selected_records:b.count,queue_sha256:b.queue_sha256,records:b.records};
}
export async function run(client,args,deps,pin=PRODUCTION,evidence=null,now){
  const opts=options(args);
  let open=false;
  try{
    await client.query(SQL.begin);open=true;
    for(const q of [SQL.statement,SQL.lock,SQL.idle,SQL.timezone])await client.query(q);
    const cols=(await client.query(SQL.schema)).rows.map(c=>c.column_name);
    check(REQUIRED.every(c=>cols.includes(c))&&!cols.some(c=>['firm_id','tenant_id','workspace_id'].includes(c)),'Unexpected vendor schema or tenant scope.');
    const rows=(await client.query(SQL.inventory)).rows;
    const a=buildAudit(deps,rows,auditOptions(['--scope=neither']));
    const out=makeReport(a,rows,opts,pin,evidence,now);
    await client.query(SQL.rollback);open=false;return out;
  }catch(e){if(open)try{await client.query(SQL.rollback);}catch{}throw e;}
}
function readEvidence(path){
  const stat=statSync(path);
  check(stat.isFile()&&stat.size<=MAX_EVIDENCE_BYTES,'Evidence file must be a regular JSON file up to 128 KiB.');
  const bytes=readFileSync(path);
  check(bytes.length<=MAX_EVIDENCE_BYTES,'Evidence file exceeded size limit.');
  try{return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));}catch{throw new Stop('Invalid evidence JSON.');}
}
async function main(){
  const args=process.argv.slice(2);
  if(args.length===1&&args[0]==='--help'){
    console.log('Phase 5C.1: node scripts/contact-enrichment/priority5c1.mjs [--summary | --batch=mail-01 [--template | --evidence=PATH]]');
    console.log('Snapshot-pinned manual research and evidence preview only. No apply flags.');return;
  }
  const opts=options(args),evidence=opts.evidence?readEvidence(opts.evidence):null;
  const deps=repositoryDependencies(),db=await import('../../db/pool.js');
  const pool=db.pool??db.default?.pool??db.default;let client;
  try{client=await pool.connect();console.log(JSON.stringify(await run(client,args,deps,PRODUCTION,evidence),null,2));}
  finally{try{client?.release(true);}finally{await pool.end();}}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  main().catch(e=>{console.error(e instanceof Stop?e.message:'Phase 5C.1 stopped. Code '+(/^[A-Z0-9_]+$/.test(e.code??'')?e.code:'unknown'));process.exitCode=1;});
}
