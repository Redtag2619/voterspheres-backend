import {businessCategories} from './categories.mjs';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {audit} from './engine.mjs';
import {validateSourcedVendorManifest} from '../../services/sourcedVendorImport.js';

const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const categories=['mail','consultants','businesses','organizations'];
const manifestHash='5540495c6e14fb333d905199068af5e8e38212b4775f20b8782c4f2c125887ca';
const evidenceHash='3a9cd9182928d625b091a0f4242242cddcb8353996e3f90ce9beee39a9e18407';
class Stop extends Error {}
function check(ok,message){if(!ok)throw new Stop(message);}
const json=file=>JSON.parse(readFileSync(new URL(file,import.meta.url),'utf8').replace(/^\uFEFF/,''));
export function inputs(){
  const m=validateSourcedVendorManifest(json('../../data/sourcedVendorImport.json'));
  const evidence=json('./email4.json');
  check(digest(m)===manifestHash && digest(evidence)===evidenceHash,'Batch 67 manifest or Phase 4 evidence changed. Review before proceeding.');
  return {m,evidence};
}
export function options(args){
  const [category,...rest]=args;
  check(categories.includes(category),"Choose mail, consultants, businesses or organizations.");
  args=rest;
  const apply=args.includes('--apply'),undo=args.includes('--undo');
  const hashes=args.filter(a=>/^--expected-plan=[a-f0-9]{64}$/.test(a));
  check(args.length===Number(apply)+Number(undo)+hashes.length && hashes.length===Number(apply),
    'Use [--undo] for preview. Writes require --apply and one --expected-plan=<64 lowercase hex digits>.');
  return {category,apply,undo,expected:hashes[0]?.slice(16)};
}
function metadata(row,p){
  let n;
  try{n=JSON.parse(row.notes_text,(_,v)=>{
    if(typeof v==='number'&&!Number.isSafeInteger(v))throw Error();
    return v;
  });}catch{throw new Stop('Unsafe vendor metadata: '+p.name);}
  check(n?.directory_profile===p.external_id && n.source_url===p.source_url &&
    (n.entity_type??'business')===(p.entity_type??'business') &&
    n.committee_id===p.committee_id && n.identity_basis===p.identity_basis &&
    n.identity_source_url===p.identity_source_url && n.contact_purpose===p.contact_purpose &&
    n.fec_identity_status==='not_linked' && n.field_sources?.website===p.field_sources.website &&
    !Array.isArray(n.field_sources) && n.contact_delivery_verified===false,
    'Vendor provenance mismatch: '+p.name);
  return n;
}
const groups=evidence=>Object.entries(Object.groupBy(evidence,e=>e.external_id));
function plan(rows,undo,category){
  const {m,evidence:all}=inputs();
  const evidence=all[category];
  const batch='contact-email-4-'+category;
  check(evidence.length>0,'Empty batch');
  check(rows.length<=10000,'Inventory exceeds Phase 4 safety limit.');
  const baseline=audit(m,[],rows);
  check(!baseline.summary.held,'Resolve directory identity holds first.');
  let completed=0;
  const changes=groups(evidence).map(([id,items])=>{
    const p=m.profiles.find(x=>x.external_id===id),r=rows.find(x=>x.external_id===id);
    check(r.id!=null && r.name===p.name && r.vendor_name===p.name &&
      r.website===p.website && r.category===(p.category||'Political services') && r.source===m.source,
      'Phase 4 identity drift: '+p.name);
    const assigned=p.entity_type&&p.entity_type!=='business'?'organizations':businessCategories[id];
    check(assigned===category && items.length===1 && items[0].field==='email' &&
      r.phone===items[0].phone && !!r.phone?.trim() && p.email===null,'Phone or scope changed: '+p.name);
    const n=metadata(r,p),history=n.contact_enrichment_history??[];
    check(Array.isArray(history),'Malformed history: '+p.name);
    const last=history.at(-1);
    const active=last?.batch===batch && last.action==='fill';
    if(active){
      completed++;
      check(last.evidence_sha256===evidenceHash && last.vendor_id===String(r.id) &&
        items.every(e=>r[e.field]===e.value && n.field_sources[e.field]===e.source),
        'Existing Phase 4 data changed: '+p.name);
      if(undo)check(last.xid===r.version,'Later edit detected. Undo blocked: '+p.name);
    }else{
      check(!undo,'No intact Phase 4 to undo.');
      for(const e of items)check(r[e.field]===null && p[e.field]===null &&
        !Object.hasOwn(n.field_sources,e.field),'Expected an empty field without prior source: '+p.name+' '+e.field);
    }
    return {r,n,items,batch};
  });
  check(!completed||completed===changes.length,'Partial Phase 4 detected. Manual review required.');
  if(!completed){
    const checked=audit(m,evidence,rows);
    check(checked.summary.review_fields===evidence.length&&!checked.summary.blocked,'Duplicate contact or rejected evidence. Review email4.json and inventory.');
  }
  const done=!!completed&&!undo;
  const action=undo?'undo':done?'already_applied':'fill';
  const preview={batch,category,action,scope:m.profiles.length,coverage:baseline.summary.coverage,
    vendors_planned:done?0:changes.length,fields_planned:done?0:evidence.length,
    proposals:changes.map(({r,items})=>({id:r.id,name:r.name,changes:items.map(e=>({
      field:e.field,from:r[e.field],to:undo?null:e.value,source:e.source,checked_on:e.checked_on,note:e.note
    }))}))};
  const hash=digest([2,manifestHash,evidenceHash,preview,changes.map(({r})=>[r.id,r.version,r.updated,r.notes_text,r.phone,r.email])]);
  return {changes,preview,hash};
}
const inventory=`SELECT id,external_id,source,vendor_name,name,website,email,phone,category,
  notes::text AS notes_text, updated_at::text AS updated,xmin::text AS version
  FROM public.vendors ORDER BY id LIMIT 10001`;
async function snapshot(client){
  const schema=(await client.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='vendors'")).rows;
  check(schema.length&&!schema.some(c=>['firm_id','tenant_id','workspace_id'].includes(c.column_name)),'Unexpected vendor scope. Review schema.');
  return (await client.query(inventory)).rows;
}
async function write(client,{r,n,items,batch},hash,undo,stamp){
  const params=[r.id,r.external_id,r.source,r.version];
  const set=[],guards=[];
  for(const e of items){
    check(e.field==='email','Unsupported column');
    params.push(e.value);
    if(undo){
      guards.push(e.field+'=$'+params.length);
      set.push(e.field+'=NULL');
      delete n.field_sources[e.field];
    }else{
      guards.push(e.field+' IS NULL');
      set.push(e.field+'=$'+params.length);
      n.field_sources[e.field]=e.source;
    }
  }
  n.contact_enrichment_history??=[];
  n.contact_enrichment_history.push({batch,action:undo?'undo':'fill',vendor_id:String(r.id),
    plan_sha256:hash,evidence_sha256:evidenceHash,xid:stamp.xid,at:new Date(stamp.at).toISOString(),
    fields:items.map(e=>({field:e.field,source:e.source,checked_on:e.checked_on,
      value_sha256:digest(e.value),purpose:e.purpose}))});
  params.push(JSON.stringify(n));
  const sql='UPDATE public.vendors SET '+set.join(', ')+', notes=$'+params.length+
    ', updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND external_id=$2 AND source=$3 AND xmin::text=$4 AND '+guards.join(' AND ')+' RETURNING id';
  const res=await client.query(sql,params);
  check(res.rowCount===1&&String(res.rows[0].id)===String(r.id),'Update guard failed: '+r.name);
}
export async function run(client,args){
  const {category,apply,expected,undo}=options(args);
  let open=false,committing=false;
  try{
    await client.query(apply?'BEGIN':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');open=true;
    await client.query("SET LOCAL statement_timeout='10s'");
    await client.query("SET LOCAL lock_timeout='2s'");
    await client.query("SET LOCAL idle_in_transaction_session_timeout='30s'");
    await client.query("SET LOCAL TIME ZONE 'UTC'");
    if(apply)await client.query('LOCK TABLE public.vendors IN SHARE ROW EXCLUSIVE MODE');
    const before=await snapshot(client);
    const {changes,preview,hash}=plan(before,undo,category);
    if(!apply){
      await client.query('ROLLBACK');open=false;
      return {...preview,mode:'read only',plan_sha256:preview.fields_planned?hash:null,fields_written:0};
    }
    check(preview.fields_planned&&expected===hash,'No pending changes or stale preview. Run preview again.');
    const stamp=(await client.query('SELECT (txid_current() % 4294967296)::text AS xid, CURRENT_TIMESTAMP AS at')).rows[0];
    for(const c of changes)await write(client,c,hash,undo,stamp);
    const after=await snapshot(client);
    check(before.length===after.length,'Inventory size changed.');
    for(const [i,r] of before.entries()){
      const a=after[i],c=changes.find(x=>x.r.id===r.id);
      if(!c){check(digest(a)===digest(r),'Unrelated vendor changed.');continue;}
      const wanted={...r,notes_text:a.notes_text,updated:a.updated,version:stamp.xid};
      for(const e of c.items)wanted[e.field]=undo?null:e.value;
      check(digest(a)===digest(wanted),'Contact verification failed.');
      const {isDeepStrictEqual}=await import('node:util');
      check(isDeepStrictEqual(JSON.parse(a.notes_text),c.n),'Metadata verification failed.');
    }
    const next=plan(after,false,category);
    check(next.preview.fields_planned===(undo?changes.length:0),'Unexpected repeat preview.');
    committing=true;
    const result=await client.query('COMMIT');open=false;
    check(result.command==='COMMIT','Commit not confirmed.');
    return {mode:'committed',action:preview.action,plan_sha256:hash,vendors_changed:changes.length,
      fields_changed:preview.fields_planned,coverage:next.preview.coverage};
  }catch(err){
    if(open)try{await client.query('ROLLBACK');}catch{}
    if(committing)throw new Stop('Commit outcome uncertain. Run a new read-only preview before retrying.');
    throw err;
  }
}
async function main(){
  const args=process.argv.slice(2);
  options(args);inputs();
  const db=await import('../../db/pool.js');
  const pool=db.pool??db.default?.pool??db.default;
  let client;
  try{
    client=await pool.connect();
    console.log(JSON.stringify(await run(client,args),null,2));
  }finally{try{client?.release(true);}finally{await pool.end();}}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  main().catch(e=>{
    console.error(e instanceof Stop?e.message:'Phase 4 failed. Code '+(/^[A-Z0-9_]+$/.test(e.code??'')?e.code:'unknown'));
    process.exitCode=1;
  });
}
