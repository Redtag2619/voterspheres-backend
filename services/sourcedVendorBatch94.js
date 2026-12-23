// Additive Batch 94. Preserve the closed Batch 67–93 manifests and Phase 1–5A scope.
import {createHash} from 'node:crypto';
import {validateInputs as validateBatch93Inputs,planBatch93} from './sourcedVendorBatch93.js';

export const BASE_HASH='5540495c6e14fb333d905199068af5e8e38212b4775f20b8782c4f2c125887ca';
export const PRIOR_HASH='1f4e3f8004097bd63db3037748aff291ce8fce775243c82cca87eafaae5bdb4d';
export const BATCH69_HASH='97cf6426fcbc10388ed15fd997117fc7537f0abf9942706a4f50a5407d93c89e';
export const BATCH70_HASH='83999c9ca5c850518740742e7bcfa45a59bcef3f76b2dd4f0a10961b85f76e4f';
export const BATCH71_HASH='6188b145f4a8773c1a214b62b55cf2446f9c0f780bd6905b5f66443d52693b63';
export const BATCH72_HASH='26319882a69ca331c3483552ef9fe2980be5cee46c11b32eac62e477176eb42c';
export const BATCH73_HASH='b62459dd2d3933692859e4827d2cc1bc0cd853565d6b7ff22531b0aca2183421';
export const BATCH74_HASH='7263ffe191fe232b3dc621385bad4eb613d8a70951e168198c648807d2a44763';
export const BATCH75_HASH='0f02e2943cefbb74a038ff03f39e7de3e65cff9e229791b50f26855d83fe9292';
export const BATCH76_HASH='1f48a99d91c18755e988374a54b88efc2fb13117145ca36626be0748cca08ce4';
export const BATCH77_HASH='f9dd80de9e493198f5b9fea26b9207ce7aacdcb0a9d80103b6efd01d7cab84f0';
export const BATCH78_HASH='a6a1c165ff6039556ed9f1af3ceba9badac0ff478b8dffe0bfc3708a246a02ac';
export const BATCH79_HASH='3cf2fd0e6853407fbc5af98c38f7bb7c66f38933a754c85ec40b8542da0dc0fd';
export const BATCH80_HASH='8f27c3155b85d5ea056bb386b6668944ffe67179583cc6d92e4f2282ec52d8f0';
export const BATCH81_HASH='bb928790249de455683120577e373911d4e647096a4e992874530299f9fc081e';
export const BATCH82_HASH='56a75c03ec04ebbb9c293b050df4badcff0eb5f1fe23816b885b3c2c1775b76d';
export const BATCH83_HASH='ddb904661a7c12502f66dd0092403c3ef63fd508651b36bf6367747f51c0a5ca';
export const BATCH84_HASH='6d5ba4a5ee287680149dd65e887472b4d94f595d36ed9afd932955a70160048b';
export const BATCH85_HASH='0f39884b31bc3149e641719effc923143de45a751fbcd68698fd32d475ed103b';
export const BATCH86_HASH='0c203102d4646680200bca7afe1e557e59a899fcedfe44e9a63e29efafa5a217';
export const BATCH87_HASH='103428acdf1fcbd6ea948c19ab2d4739746bff916ba7c8204077926e24e87ac5';
export const BATCH88_HASH='0160925faa2016773616381cca368396a40fbb5872b821b805e85e36fec7df60';
export const BATCH89_HASH='041329c6b9833a4a32a474ef16ab6a20308ced60dde4c279bf46a49f8fb23198';
export const BATCH90_HASH='fe18ffa0981dbecbc9fdde22ca94fd32a1d3b734d704291421bbebc935db1dd8';
export const BATCH91_HASH='9e7a50a6de77f10a3577b83047fe459239fa6041ca38ce369afdfa20d3b219ad';
export const BATCH92_HASH='af30e98a18f60e3e13c2702e921c8f47b623983adfb3958f543daf9803303f3c';
export const BATCH93_HASH='1acf3e17328873cfe23967659b7a73b5305363b49293b3f45dffe2f892a4c71e';
export const BATCH_HASH='9be4648781ea59ee1113e271d5d2f4f2c6bf12519f4fcb09865f041b2aa27cfc';
const sha=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail=message=>Object.assign(new Error(message),{code:'BATCH94_BLOCKED'});
const check=(ok,message)=>{if(!ok)throw fail(message);};
const source='sourced_company_directory', type='Political services', maxRows=10000;
const host=v=>{try{const u=new URL(v);return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password?u.hostname.toLowerCase().replace(/^www\./,''):'';}catch{return '';}};
const norm=v=>String(v??'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const email=v=>String(v??'').trim().toLowerCase();
const phone=v=>{const raw=String(v??'');if(/^\s*(?:1[-. ]*)?\(?855\)?[-. ]*WIN[-. ]*VOTE\s*$/i.test(raw))return '8559468683';return raw.replace(/[^0-9]/g,'').replace(/^1(?=\d{10}$)/,'');};
// Related trading names/domains/phones are review gates, not a license to merge.
const alias={
  "directory:web:abcsigns.biz": [
    "ABC Signs",
    "ABC Sign Shop"
  ],
  "directory:web:yardsignwholesale.com": [
    "Sign Depot",
    "YardSignWholesale",
    "Solution Graphics",
    "Sign Depot Co - Viet Plaza Orlando"
  ],
  "directory:web:deliverysigns.com": [
    "Delivery Signs",
    "The Yard Signs",
    "TheYardSigns"
  ],
  "directory:web:campaigngraphics.com": [
    "Campaign Graphics Inc",
    "Campaign Graphics LLC"
  ],
  "directory:web:pittalaw.com": [
    "Pitta Law",
    "Pitta LLP Law Firm"
  ],
  "directory:web:nyelectionlaw.com": [
    "NY Election Law",
    "New York Election Law",
    "Aaron Foldenauer Law",
    "Law Office of Aaron Foldenauer",
    "NYElectionLaw.com"
  ],
  "directory:web:incompliance.net": [
    "In Compliance",
    "InCompliance Inc"
  ],
  "directory:web:absolute-print.com": [
    "Absolute Print",
    "Absolute Solutions Inc"
  ],
  "directory:web:ctpok.net": [
    "Campaign Technology Professionals",
    "CTP Oklahoma"
  ],
  "directory:web:imagepointe.com": [
    "Image Pointe Inc",
    "Dignity Apparel"
  ],
  "directory:web:electionsource.com": [
    "Election Source",
    "MC&E Inc",
    "MC&E",
    "MC&E Inc / ElectionSource"
  ],
  "directory:web:voterite.com": [
    "Votrite LLC",
    "VoteRite Inc",
    "VotRite Electronic Voting Technology"
  ],
  "directory:web:politicallawnsigns.com": [
    "PoliticalLawnSigns.com",
    "Aquecs Inc",
    "Cross & Oberlie",
    "Cross and Oberlie"
  ],
  "directory:web:tbfus.com": [
    "The Beanie Factory",
    "Beanie Factory",
    "Haakwear",
    "Haakwear LLC"
  ],
  "directory:web:promo.tigereyepromotions.com": [
    "Tigereye",
    "Tigereye Design",
    "Tiger Eye Promotions"
  ],
  "directory:web:yeselections.com": [
    "Yes Elections",
    "Election America",
    "Election-America",
    "Election America Inc",
    "Election-America Inc"
  ],
  "directory:web:politicalsign.com": [
    "PoliticalSign.com",
    "Political Sign",
    "Designer Graphics",
    "Danwal LLC",
    "Danwal Inc"
  ],
  "directory:web:gbsvote.com": [
    "Governmental Business Systems",
    "Governmental Business Systems Inc",
    "GBS Vote"
  ],
  "directory:web:tenexsolutions.com": [
    "Tenex Software Solutions",
    "Tenex Solutions"
  ]
};
const relatedHosts={
  "directory:web:yardsignwholesale.com": [
    "supersavingsign.com"
  ],
  "directory:web:deliverysigns.com": [
    "theyardsigns.com"
  ],
  "directory:web:electionsource.com": [
    "ballotchart.com"
  ],
  "directory:web:voterite.com": [
    "votrite.com",
    "votritemobil.com",
    "mobilevotingbyvotrite.com"
  ],
  "directory:web:politicallawnsigns.com": [
    "promotesigns.com"
  ],
  "directory:web:tbfus.com": [
    "haakwear.com"
  ],
  "directory:web:promo.tigereyepromotions.com": [
    "tigereyedesign.com",
    "tigereyepromotions.com"
  ],
  "directory:web:yeselections.com": [
    "election-america.com",
    "electionamerica.com"
  ],
  "directory:web:politicalsign.com": [
    "danwal.com"
  ]
};
const relatedPhones={
  "directory:web:abcsigns.biz": [
    "8777446750"
  ],
  "directory:web:yardsignwholesale.com": [
    "8774187446"
  ],
  "directory:web:deliverysigns.com": [
    "8555966381"
  ],
  "directory:web:campaigngraphics.com": [
    "8008829444"
  ],
  "directory:web:imagepointe.com": [
    "8669015955",
    "8669015505"
  ],
  "directory:web:politicallawnsigns.com": [
    "8888644114"
  ],
  "directory:web:promo.tigereyepromotions.com": [
    "8008443739"
  ]
};
const relatedEmails={
  "directory:web:politicalsign.com": [
    "sales@danwal.com"
  ],
  "directory:web:gbsvote.com": [
    "support@gbsvote.com"
  ],
  "directory:web:tenexsolutions.com": [
    "sales@tenexsolutions.com"
  ]
};
const namesFor=p=>new Set([p.name,...(alias[p.external_id]??[])].map(norm));
const hostsFor=p=>new Set([host(p.website),...(relatedHosts[p.external_id]??[])]);
const phonesFor=p=>new Set([phone(p.phone),...(relatedPhones[p.external_id]??[])].filter(Boolean));
export function validateInputs(base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch75,batch76,batch77,batch78,batch79,batch80,batch81,batch82,batch83,batch84,batch85,batch86,batch87,batch88,batch89,batch90,batch91,batch92,batch93,batch){
 check(sha(base)===BASE_HASH&&base.profiles.length===773,'Batch 67 baseline changed. Stop for review.');
 check(sha(prior)===PRIOR_HASH,'Batch 68 supplemental manifest changed. Stop for review.');
 check(sha(batch69)===BATCH69_HASH,'Batch 69 R1 supplemental manifest changed. Stop for review.');
 check(sha(batch70)===BATCH70_HASH,'Batch 70 supplemental manifest changed. Stop for review.');
 check(sha(batch71)===BATCH71_HASH,'Batch 71 supplemental manifest changed. Stop for review.');
 check(sha(batch72)===BATCH72_HASH,'Batch 72 supplemental manifest changed. Stop for review.');
 check(sha(batch73)===BATCH73_HASH,'Batch 73 supplemental manifest changed. Stop for review.');
 check(sha(batch74)===BATCH74_HASH,'Batch 74 supplemental manifest changed. Stop for review.');
 check(sha(batch75)===BATCH75_HASH,'Batch 75 supplemental manifest changed. Stop for review.');
 check(sha(batch76)===BATCH76_HASH,'Batch 76 supplemental manifest changed. Stop for review.');
 check(sha(batch77)===BATCH77_HASH,'Batch 77 supplemental manifest changed. Stop for review.');
 check(sha(batch78)===BATCH78_HASH,'Batch 78 supplemental manifest changed. Stop for review.');
 check(sha(batch79)===BATCH79_HASH,'Batch 79 supplemental manifest changed. Stop for review.');
 check(sha(batch80)===BATCH80_HASH,'Batch 80 supplemental manifest changed. Stop for review.');
 check(sha(batch81)===BATCH81_HASH,'Batch 81 supplemental manifest changed. Stop for review.');
 check(sha(batch82)===BATCH82_HASH,'Batch 82 supplemental manifest changed. Stop for review.');
 check(sha(batch83)===BATCH83_HASH,'Batch 83 supplemental manifest changed. Stop for review.');
 check(sha(batch84)===BATCH84_HASH,'Batch 84 supplemental manifest changed. Stop for review.');
 check(sha(batch85)===BATCH85_HASH,'Batch 85 supplemental manifest changed. Stop for review.');
 check(sha(batch86)===BATCH86_HASH,'Batch 86 supplemental manifest changed. Stop for review.');
 check(sha(batch87)===BATCH87_HASH,'Batch 87 supplemental manifest changed. Stop for review.');
 check(sha(batch88)===BATCH88_HASH,'Batch 88 supplemental manifest changed. Stop for review.');
 check(sha(batch89)===BATCH89_HASH,'Batch 89 supplemental manifest changed. Stop for review.');
 check(sha(batch90)===BATCH90_HASH,'Batch 90 supplemental manifest changed. Stop for review.');
 check(sha(batch91)===BATCH91_HASH,'Batch 91 supplemental manifest changed. Stop for review.');
 check(sha(batch92)===BATCH92_HASH,'Batch 92 supplemental manifest changed. Stop for review.');
 check(sha(batch93)===BATCH93_HASH,'Batch 93 supplemental manifest changed. Stop for review.');
 validateBatch93Inputs(base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch75,batch76,batch77,batch78,batch79,batch80,batch81,batch82,batch83,batch84,batch85,batch86,batch87,batch88,batch89,batch90,batch91,batch92,batch93);
 const baselineProfiles=[...base.profiles,...prior.profiles,...batch69.profiles,...batch70.profiles,...batch71.profiles,...batch72.profiles,...batch73.profiles,...batch74.profiles,...batch75.profiles,...batch76.profiles,...batch77.profiles,...batch78.profiles,...batch79.profiles,...batch80.profiles,...batch81.profiles,...batch82.profiles,...batch83.profiles,...batch84.profiles,...batch85.profiles,...batch86.profiles,...batch87.profiles,...batch88.profiles,...batch89.profiles,...batch90.profiles,...batch91.profiles,...batch92.profiles,...batch93.profiles];
 check(sha(batch)===BATCH_HASH&&batch.version===1&&batch.source===source&&batch.profile_scope==='canonical_business_profiles_only'&&batch.profiles.length===19,'Batch 94 reviewed manifest changed.');
 const ids=new Set(baselineProfiles.map(p=>p.external_id)),domains=new Set(baselineProfiles.map(p=>host(p.website))),names=new Set(baselineProfiles.map(p=>norm(p.name)));
 for(const p of batch.profiles){
  const h=host(p.website);
  check(h&&p.external_id==='directory:web:'+h&&!ids.has(p.external_id)&&![...hostsFor(p)].some(x=>domains.has(x))&&![...namesFor(p)].some(x=>names.has(x)),'Duplicate or invalid directory identity: '+p.name);
  check(p.checked_on==='2026-12-23'&&p.fec_identity_status==='not_linked'&&p.entity_type==='business'&&p.category===type&&host(p.source_url)===h,'Invalid review provenance: '+p.name);
  check(p.email===null||/^[^\s@<>?]+@[^\s@<>?]+\.[^\s@<>?]+$/.test(p.email),'Invalid email: '+p.name);
  check(/^\d{3}-\d{3}-\d{4}$/.test(p.phone),'Invalid phone: '+p.name);
  for(const k of ['website','email','phone'])check(p[k]?host(p.field_sources[k])===h&&(k!=='website'||p.field_sources[k]===p.source_url):!Object.hasOwn(p.field_sources,k),'Unqualified contact source: '+p.name);
  ids.add(p.external_id);for(const d of hostsFor(p))domains.add(d);for(const n of namesFor(p))names.add(n);
 }
}
function identity(row,p){
 return !!row&&row.external_id===p.external_id&&row.source===source&&row.name===p.name&&row.vendor_name===p.name&&row.website===p.website&&row.category===(p.category||type);
}
function collision(row,p){
 const known=namesFor(p),domains=hostsFor(p),phones=phonesFor(p);
 return known.has(norm(row.name))||known.has(norm(row.vendor_name))||domains.has(host(row.website))||domains.has(String(row.external_id??'').replace(/^directory:web:/,''))||
 (p.email&&[email(p.email),...(relatedEmails[p.external_id]??[])].includes(email(row.email)))||phones.has(phone(row.phone));
}
export function planBatch94(base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch75,batch76,batch77,batch78,batch79,batch80,batch81,batch82,batch83,batch84,batch85,batch86,batch87,batch88,batch89,batch90,batch91,batch92,batch93,batch,existing){
 validateInputs(base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch75,batch76,batch77,batch78,batch79,batch80,batch81,batch82,batch83,batch84,batch85,batch86,batch87,batch88,batch89,batch90,batch91,batch92,batch93,batch);
 check(Array.isArray(existing)&&existing.length<=maxRows,'Vendor inventory exceeds preview budget.');
 check(existing.every(r=>r.id!=null)&&new Set(existing.map(r=>String(r.id))).size===existing.length,'Duplicate or missing inventory ID.');
 const baseline=planBatch93(base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch75,batch76,batch77,batch78,batch79,batch80,batch81,batch82,batch83,batch84,batch85,batch86,batch87,batch88,batch89,batch90,batch91,batch92,batch93,existing);
 check(baseline.preserved===981&&baseline.inserts===0&&baseline.conflicts===0,'Resolve the combined Batch 67–93 baseline before adding vendors.');
 const baselineRows=new Map(existing.map(r=>[r.external_id,r]));
 for(const p of [...base.profiles,...prior.profiles,...batch69.profiles,...batch70.profiles,...batch71.profiles,...batch72.profiles,...batch73.profiles,...batch74.profiles,...batch75.profiles,...batch76.profiles,...batch77.profiles,...batch78.profiles,...batch79.profiles,...batch80.profiles,...batch81.profiles,...batch82.profiles,...batch83.profiles,...batch84.profiles,...batch85.profiles,...batch86.profiles,...batch87.profiles,...batch88.profiles,...batch89.profiles,...batch90.profiles,...batch91.profiles,...batch92.profiles,...batch93.profiles])check(identity(baselineRows.get(p.external_id),p),'Prior directory identity drift: '+p.name);
 const actions=batch.profiles.map(p=>{
  const exact=existing.filter(r=>r.external_id===p.external_id);
  const other=existing.filter(r=>r.external_id!==p.external_id&&collision(r,p));
  const conflicts=[...other.map(r=>r.id),...exact.filter(r=>!identity(r,p)||exact.length>1).map(r=>r.id)];
  const details={external_id:p.external_id,name:p.name,website:p.website,email:p.email,phone:p.phone,source_url:p.source_url,field_sources:p.field_sources,checked_on:p.checked_on};
  if(conflicts.length)return {...details,action:'conflict',collision_ids:[...new Set(conflicts)],reason:'Identity, alias, website, or contact collision requires review'};
  return exact.length?{...details,action:'preserve_existing',existing_id:exact[0].id,reason:'Existing values are never overwritten'}:{...details,action:'insert',collision_ids:[]};
 });
 return {batch:94,base_manifest_sha256:BASE_HASH,prior_manifest_sha256:PRIOR_HASH,batch69_manifest_sha256:BATCH69_HASH,batch70_manifest_sha256:BATCH70_HASH,batch71_manifest_sha256:BATCH71_HASH,batch72_manifest_sha256:BATCH72_HASH,batch73_manifest_sha256:BATCH73_HASH,batch74_manifest_sha256:BATCH74_HASH,batch75_manifest_sha256:BATCH75_HASH,batch76_manifest_sha256:BATCH76_HASH,batch77_manifest_sha256:BATCH77_HASH,batch78_manifest_sha256:BATCH78_HASH,batch79_manifest_sha256:BATCH79_HASH,batch80_manifest_sha256:BATCH80_HASH,batch81_manifest_sha256:BATCH81_HASH,batch82_manifest_sha256:BATCH82_HASH,batch83_manifest_sha256:BATCH83_HASH,batch84_manifest_sha256:BATCH84_HASH,batch85_manifest_sha256:BATCH85_HASH,batch86_manifest_sha256:BATCH86_HASH,batch87_manifest_sha256:BATCH87_HASH,batch88_manifest_sha256:BATCH88_HASH,batch89_manifest_sha256:BATCH89_HASH,batch90_manifest_sha256:BATCH90_HASH,batch91_manifest_sha256:BATCH91_HASH,batch92_manifest_sha256:BATCH92_HASH,batch93_manifest_sha256:BATCH93_HASH,batch_manifest_sha256:BATCH_HASH,
  plan_sha256:sha({base:BASE_HASH,prior:PRIOR_HASH,batch69:BATCH69_HASH,batch70:BATCH70_HASH,batch71:BATCH71_HASH,batch72:BATCH72_HASH,batch73:BATCH73_HASH,batch74:BATCH74_HASH,batch75:BATCH75_HASH,batch76:BATCH76_HASH,batch77:BATCH77_HASH,batch78:BATCH78_HASH,batch79:BATCH79_HASH,batch80:BATCH80_HASH,batch81:BATCH81_HASH,batch82:BATCH82_HASH,batch83:BATCH83_HASH,batch84:BATCH84_HASH,batch85:BATCH85_HASH,batch86:BATCH86_HASH,batch87:BATCH87_HASH,batch88:BATCH88_HASH,batch89:BATCH89_HASH,batch90:BATCH90_HASH,batch91:BATCH91_HASH,batch92:BATCH92_HASH,batch93:BATCH93_HASH,batch:BATCH_HASH,existing,actions}),actions,
  baseline_preserved:981,scanned_vendor_rows:existing.length,
  inserts:actions.filter(a=>a.action==='insert').length,
  preserved:981+actions.filter(a=>a.action==='preserve_existing').length,
  conflicts:actions.filter(a=>a.action==='conflict').length};
}
export const SQL=Object.freeze({
 beginRead:'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
 beginWrite:'BEGIN ISOLATION LEVEL SERIALIZABLE',
 statement:"SET LOCAL statement_timeout='15s'",lockTimeout:"SET LOCAL lock_timeout='2s'",
 idle:"SET LOCAL idle_in_transaction_session_timeout='30s'",
 lock:'LOCK TABLE public.vendors IN SHARE ROW EXCLUSIVE MODE',
 schema:"SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='vendors'",
 inventory:`SELECT v.id,v.external_id,v.source,v.vendor_name,v.name,v.website,v.email,v.phone,v.status,v.category,v.contract_value,
 v.notes::text AS notes_text,v.updated_at::text AS updated,v.xmin::text AS version,to_jsonb(v)::text AS row_json
 FROM public.vendors v ORDER BY v.id LIMIT 10001`,
 insert:`INSERT INTO public.vendors(external_id,vendor_name,name,source,website,email,phone,status,category,contract_value,notes,source_updated_at,last_imported_at,created_at,updated_at)
 VALUES($1,$2,$2,'sourced_company_directory',$3,$4,$5,'research','Political services',NULL,$6,$7::date,NOW(),NOW(),NOW()) RETURNING id`,
 rollback:'ROLLBACK',commit:'COMMIT'
});
const columns=['id','external_id','source','vendor_name','name','website','email','phone','status','category','contract_value','notes','source_updated_at','last_imported_at','created_at','updated_at'];
function provenance(p){return {directory_profile:p.external_id,source_url:p.source_url,field_sources:p.field_sources,checked_on:p.checked_on,contact_delivery_verified:false,fec_identity_status:'not_linked'};}
export async function runBatch94(pool,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch75,batch76,batch77,batch78,batch79,batch80,batch81,batch82,batch83,batch84,batch85,batch86,batch87,batch88,batch89,batch90,batch91,batch92,batch93,batch,{apply=false,expectedPlan}={}){
 validateInputs(base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch75,batch76,batch77,batch78,batch79,batch80,batch81,batch82,batch83,batch84,batch85,batch86,batch87,batch88,batch89,batch90,batch91,batch92,batch93,batch);
 check(!apply||/^[a-f0-9]{64}$/.test(expectedPlan??''),'Apply requires a reviewed preview SHA-256.');
 const client=await pool.connect();let open=false,committing=false;
 try{
  await client.query(apply?SQL.beginWrite:SQL.beginRead);open=true;
  for(const q of [SQL.statement,SQL.lockTimeout,SQL.idle])await client.query(q);
  if(apply)await client.query(SQL.lock);
  const cols=(await client.query(SQL.schema)).rows.map(r=>r.column_name);
  check(columns.every(c=>cols.includes(c))&&!['firm_id','tenant_id','workspace_id'].some(c=>cols.includes(c)),'Unexpected vendor schema or tenant scope.');
  const before=(await client.query(SQL.inventory)).rows;
  check(before.length<=maxRows,'Inventory limit exceeded.');
  const plan=planBatch94(base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch75,batch76,batch77,batch78,batch79,batch80,batch81,batch82,batch83,batch84,batch85,batch86,batch87,batch88,batch89,batch90,batch91,batch92,batch93,batch,before);
  if(!apply){
   await client.query(SQL.rollback);open=false;
   return {ok:true,mode:'preview',...plan,records_inserted:0,existing_records_changed:0,opportunities_changed:0,fec_records_changed:0};
  }
  check(plan.plan_sha256===expectedPlan,'Vendor inventory or reviewed manifest changed. Run a fresh preview.');
  check(plan.conflicts===0,'Unresolved conflicts block the whole batch.');
  check(plan.inserts>0,'No pending additions. No write needed.');
  for(const a of plan.actions.filter(a=>a.action==='insert')){
   const p=batch.profiles.find(p=>p.external_id===a.external_id);
   const result=await client.query(SQL.insert,[p.external_id,p.name,p.website,p.email,p.phone,JSON.stringify(provenance(p)),p.checked_on]);
   check(result.rowCount===1&&result.rows[0]?.id!=null,'Insert was not confirmed: '+p.name);
   a.inserted_id=result.rows[0].id;
  }
  const after=(await client.query(SQL.inventory)).rows;
  check(after.length===before.length+plan.inserts,'Unexpected vendor row delta.');
  const byId=new Map(after.map(r=>[String(r.id),r]));
  for(const r of before)check(sha(byId.get(String(r.id)))===sha(r),'Existing vendor modified. Rolling back.');
  for(const a of plan.actions.filter(a=>a.action==='insert')){
   const p=batch.profiles.find(p=>p.external_id===a.external_id),r=byId.get(String(a.inserted_id));
   check(r&&identity(r,p)&&r.email===p.email&&r.phone===p.phone&&r.status==='research'&&r.contract_value===null,'New vendor verification failed: '+p.name);
   const {isDeepStrictEqual}=await import('node:util');
   check(isDeepStrictEqual(JSON.parse(r.notes_text),provenance(p)),'New source provenance verification failed: '+p.name);
  }
  const repeat=planBatch94(base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch75,batch76,batch77,batch78,batch79,batch80,batch81,batch82,batch83,batch84,batch85,batch86,batch87,batch88,batch89,batch90,batch91,batch92,batch93,batch,after);
  check(repeat.inserts===0&&repeat.conflicts===0&&repeat.preserved===1000,'Repeat plan did not reconcile.');
  committing=true;
  const result=await client.query(SQL.commit);open=false;
  check(result.command==='COMMIT','Commit not confirmed.');
  return {ok:true,mode:'inserted_sourced_contact_profiles',...plan,records_inserted:plan.inserts,
   existing_records_changed:0,opportunities_changed:0,fec_records_changed:0,verified_preserved_after:1000};
 }catch(error){
  if(open)try{await client.query(SQL.rollback);}catch{}
  if(committing)throw fail('Commit outcome uncertain. Run a fresh read-only preview before retrying.');
  throw error;
 }finally{client.release();}
}
