/** Phase 5C.2: read-only full evidence reconciliation. No approval or apply path. */
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync,lstatSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildAudit,repositoryDependencies,options as auditOptions,SQL} from './coverage5b.mjs';
import {PRODUCTION,batches,previewEvidence} from './priority5c1.mjs';
const sha=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const REQUIRED=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'];
const pinFile=new URL('./reconciliation5c2-pins.json',import.meta.url);
const PIN_SHA='c05bd63879a12ef071db963567ad5cdf05720a98eb9bb235e58ceec7b5293a9f';
class Stop extends Error{}
const check=(condition,message)=>{if(!condition)throw new Stop(message);};
const counts=()=>({pending:0,not_found:0,deferred:0,found:0});
const totals=()=>({records:0,phone:0,email:0,both:0,any:0,findings:counts()});
export function loadPins(){
  const pins=JSON.parse(readFileSync(pinFile,'utf8').replace(/^\uFEFF/,''));
  check(sha(pins)===PIN_SHA&&pins.inventory_sha256===PRODUCTION.inventory_sha256&&pins.phase==='5C.2'&&pins.version===1,'Reviewed reconciliation pins changed.');
  return pins;
}
export function options(args){
  check(args.length===1&&args[0].startsWith('--evidence-dir=')&&args[0].length>'--evidence-dir='.length,'Specify exactly --evidence-dir=PATH. Phase 5C.2 is read-only.');
  return {directory:args[0].slice('--evidence-dir='.length)};
}
export function loadEvidence(directory,pins){
  const dir=resolve(directory);
  check(lstatSync(dir).isDirectory()&&!lstatSync(dir).isSymbolicLink(),'Expected a regular evidence directory.');
  const names=pins.batches.map(p=>'phase5c1-'+p.batch+'-evidence.json').sort();
  const present=readdirSync(dir).sort();
  check(JSON.stringify(names)===JSON.stringify(present),'Evidence file set differs from the pinned 17-batch set; check missing or extra files.');
  const result=new Map();
  for(const p of pins.batches){
    const path=join(dir,'phase5c1-'+p.batch+'-evidence.json');
    const stat=lstatSync(path);
    check(stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=128*1024,'Evidence must be a regular JSON file within the size bound: '+p.batch);
    const bytes=readFileSync(path);check(bytes.length<=128*1024,'Evidence size exceeded: '+p.batch);
    let e;try{e=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));}catch{throw new Stop('Invalid JSON: '+p.batch);}
    check(sha(e)===p.evidence_sha256,'Evidence fingerprint mismatch: '+p.batch);
    result.set(p.batch,e);
  }
  return result;
}
function add(target,r,b){
  target.records+=b.count;
  for(const k of Object.keys(target.findings))target.findings[k]+=r.finding_counts[k];
  for(const p of r.proposals){
    target.any++;
    if(p.changes.length===2)target.both++;
    for(const c of p.changes)target[c.field]++;
  }
}
function projection(c,t){
  const o={total:c.total,phone:c.phone+t.phone,email:c.email+t.email,both:c.both+t.both,neither:c.neither-t.any};
  o.phone_only=o.phone-o.both;o.email_only=o.email-o.both;
  o.at_least_one=o.total-o.neither;o.missing_phone=o.total-o.phone;o.missing_email=o.total-o.email;
  o.incomplete=o.total-o.both;
  check(o.total===o.both+o.phone_only+o.email_only+o.neither&&Object.values(o).every(v=>Number.isInteger(v)&&v>=0),'Projected coverage does not reconcile.');
  return o;
}
// Used by reconcile after the pinned snapshot gate; exported separately for fixture tests.
export function reconcileBatches(a,list,rows,bundle,pins,pin=PRODUCTION,now){
  check(pins.inventory_sha256===pin.inventory_sha256,'Reconciliation inventory pin differs.');
  check(list.length===pins.batches.length&&bundle.size===list.length,'Batch count differs.');
  check(list.every((b,i)=>b.batch===pins.batches[i].batch&&b.count===pins.batches[i].records&&b.queue_sha256===pins.batches[i].queue_sha256),'Queue membership or ordering differs.');
  const ids=list.flatMap(b=>b.records.map(r=>r.id)), external=list.flatMap(b=>b.records.map(r=>r.external_id));
  check(ids.length===pin.neither&&new Set(ids.map(String)).size===ids.length&&new Set(external).size===external.length,'Incomplete or duplicate priority identity.');
  const occupied=[...rows],t=totals(),byCategory={},batch_list=[],sourceCounts={policy_or_terms:0,other:0};
  for(let i=0;i<list.length;i++){
    const b=list[i],p=pins.batches[i],e=bundle.get(b.batch);
    check(e&&sha(e)===p.evidence_sha256,'Evidence fingerprint mismatch: '+b.batch);
    // Reuse 5C.1's exact null-only eligibility, identity, source, phone/email normalization and collision checks.
    // Previously accepted proposals are included as occupied rows so cross-batch collisions fail closed.
    const r=previewEvidence(a,b,e,occupied,pin,now);
    check(r.proposal_sha256===p.proposal_sha256,'Proposal fingerprint mismatch: '+b.batch);
    check(r.finding_counts.pending===0,'Pending research remains: '+b.batch);
    check(Object.values(r.finding_counts).reduce((n,v)=>n+v,0)===2*b.count,'Missing research findings: '+b.batch);
    const local=totals();add(local,r,b);add(t,r,b);
    byCategory[b.category]??=totals();add(byCategory[b.category],r,b);
    for(const proposal of r.proposals)for(const c of proposal.changes){
      occupied.push({[c.field]:c.to});
      // Label only URL patterns; not a judgment of source truth, role, or routing.
      const path=new URL(c.source_url).pathname.toLowerCase();
      sourceCounts[/(privacy|terms)/.test(path)?'policy_or_terms':'other']++;
    }
    batch_list.push({batch:b.batch,category:b.category,records:b.count,queue_sha256:b.queue_sha256,evidence_sha256:p.evidence_sha256,proposal_sha256:r.proposal_sha256,prior_render_preview_observed:p.prior_render_preview_observed,findings:r.finding_counts,vendors_proposed:local.any,fields_proposed:local.phone+local.email,live_preview_revalidated:true});
  }
  check(t.records===pin.neither&&t.findings.found===t.phone+t.email&&t.findings.found+t.findings.deferred+t.findings.not_found===2*t.records,'Global finding reconciliation failed.');
  const current={total:a.coverage.total,phone:a.coverage.phone,email:a.coverage.email,both:a.coverage.both,neither:a.coverage.neither};
  const projected=projection(current,t);
  return {ok:true,phase:'5C.2',mode:'read only',status:'reconciled_manual_source_review_required',
    policy:'Evidence reconciliation only; no apply, outreach, source fetching, or delivery testing.',
    inventory_sha256:pin.inventory_sha256,baseline_verified:true,total_vendor_rows_scanned:a.scope.total_vendor_rows_scanned,
    resources_preserved:pin.total,excluded_rows:a.scope.non_manifest_rows_excluded,
    priority_records_reviewed:t.records,priority_fields_reviewed:2*t.records,batches_revalidated:batch_list.length,
    prior_render_previews_observed:batch_list.filter(b=>b.prior_render_preview_observed).length,
    previously_unconfirmed_batches_revalidated:batch_list.filter(b=>!b.prior_render_preview_observed).map(b=>b.batch),
    finding_counts:t.findings,vendors_proposed:t.any,fields_proposed:t.phone+t.email,
    proposed_phone:t.phone,proposed_email:t.email,proposed_both:t.both,
    priority_records_without_proposal:t.records-t.any,
    contact_collisions:0,cross_batch_collisions:0,
    by_category:byCategory,source_url_pattern_counts:sourceCounts,source_quality_manually_approved:false,
    current_coverage:current,projected_coverage_if_later_approved:projected,
    reconciliation_sha256:sha(['phase5c2-reconciliation-v1',pin.inventory_sha256,batch_list.map(b=>[b.batch,b.queue_sha256,b.evidence_sha256,b.proposal_sha256]),t,current,projected]),
    authorized_to_write:false,fields_written:0,existing_records_changed:0,opportunities_changed:0,fec_records_changed:0,external_requests:0,contact_delivery_verified:false,evidence_externally_verified:false,
    batch_list};
}
export function reconcile(a,rows,bundle,pins,pin=PRODUCTION,now){
  return reconcileBatches(a,batches(a,pin),rows,bundle,pins,pin,now);
}
export async function run(client,deps,bundle,pins,pin=PRODUCTION,now){
  let open=false;
  try{
    await client.query(SQL.begin);open=true;
    for(const q of [SQL.statement,SQL.lock,SQL.idle,SQL.timezone])await client.query(q);
    const cols=(await client.query(SQL.schema)).rows.map(c=>c.column_name);
    check(REQUIRED.every(c=>cols.includes(c))&&!cols.some(c=>['firm_id','tenant_id','workspace_id'].includes(c)),'Unexpected vendor schema or tenant scope.');
    const rows=(await client.query(SQL.inventory)).rows;
    const a=buildAudit(deps,rows,auditOptions(['--scope=neither']));
    const report=reconcile(a,rows,bundle,pins,pin,now);
    await client.query(SQL.rollback);open=false;return report;
  }catch(e){if(open)try{await client.query(SQL.rollback);}catch{}throw e;}
}
async function main(){
  const args=process.argv.slice(2);
  if(args.length===1&&args[0]==='--help'){
    console.log('Phase 5C.2: node scripts/contact-enrichment/reconciliation5c2.mjs --evidence-dir=PATH');return;
  }
  const opts=options(args),pins=loadPins(),bundle=loadEvidence(opts.directory,pins),deps=repositoryDependencies();
  const db=await import('../../db/pool.js'),pool=db.pool??db.default?.pool??db.default;let client;
  try{client=await pool.connect();console.log(JSON.stringify(await run(client,deps,bundle,pins),null,2));}
  finally{try{client?.release(true);}finally{await pool.end();}}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  main().catch(e=>{console.error(['Stop','AuditStop'].includes(e.constructor?.name)?e.message:'Phase 5C.2 stopped. Code '+(/^[A-Z0-9_]+$/.test(e.code??'')?e.code:'unknown'));process.exitCode=1;});
