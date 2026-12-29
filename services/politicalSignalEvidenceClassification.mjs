// NI.2.5.1: case-specific operator review. No title-based automatic classification.
import {createHash} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {positiveFirmId,assertFirmExists,checkIndex} from "./politicalSignalIntegrity.mjs";
import {SCHEMA_SQL,INVENTORY_SQL,validateInventory} from "./politicalSignalReliability.mjs";
import {DEFAULT_FEEDS} from "./politicalSignalNewsCore.mjs";
import {ISSUES} from "./politicalSignalDataQuality.mjs";

export const CASE_FIRM=7;
export const CASES=Object.freeze([
 Object.freeze({id:1297,title:"POLITICAL SIGNAL ACCEPTANCE - VALID WORKSPACE",workspace:true}),
 Object.freeze({id:1298,title:"POLITICAL SIGNAL ACCEPTANCE - FIRM WIDE",workspace:false})
]);
export const MARKER="ni251_evidence_classification";
export const BUILD="NI251-EVIDENCE-CLASSIFICATION-1";
export const REVIEW_SCHEMA="ni251-operator-review-v1";
const base=Object.freeze({phase:"NI.2.5.1",build:BUILD,source_network_requests:0,provider_requests:0,schema_changes:0,signals_created:0,signals_deleted:0,alert_records_changed:0,automatic_repairs:0,deployments:0,authorization_to_deploy:false,checksum_is_authentication:false,independent_source_verification:false,all_signal_analytics_exclude_acceptance_tests:false});
const codes=new Set(["NI251_INVALID_ARGUMENT","NI251_CASE_FIRM_REQUIRED","NI251_REVIEW_INVALID","NI251_SCHEMA_MISMATCH","NI251_INDEX_REQUIRED","NI251_TRANSACTION_MISMATCH","NI251_CASE_DRIFT","NI251_RELATIONSHIP_INVALID","NI251_REVIEW_STALE","NI251_PLAN_MISMATCH","NI251_NOTHING_APPROVED","NI251_POSTCHECK_FAILED","NI251_DB_FAILED","NI251_COMMIT_UNCERTAIN","NI251_ROLLBACK_FAILED","NI251_DATABASE_CONFIG_REQUIRED","NI251_STARTUP_FAILED"]);
const fail=code=>{throw Object.assign(Error(code),{code})};
const hash=s=>createHash("sha256").update(s).digest("hex");
const digest=o=>hash(JSON.stringify(o));
const hex=s=>typeof s==="string"&&/^[a-f0-9]{64}$/.test(s);
const obj=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const exact=(x,keys)=>obj(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const text=(s,min,max)=>typeof s==="string"&&s===s.trim()&&s.length>=min&&s.length<=max&&!/[\u0000-\u001f\u007f]/.test(s);
const blank=s=>s===null||s===undefined||typeof s==="string"&&!s.trim();
const positive=v=>Number.isSafeInteger(v)&&v>0&&v<=2147483647;
function one(r){if(!Array.isArray(r?.rows)||r.rows.length!==1)fail("NI251_DB_FAILED");return r.rows[0]}
function canonicalDate(s){return typeof s==="string"&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s}
export function explicitCaseFirm(v){try{if(positiveFirmId(v)===CASE_FIRM)return CASE_FIRM}catch{}fail("NI251_CASE_FIRM_REQUIRED")}
export function parseArgs(a){
 if(a.length===1&&["--preview","--review","--verify"].includes(a[0]))return {mode:a[0].slice(2)};
 if(a[0]==="--plan"&&a.length===2&&a[1].startsWith("--review-file=")&&a[1].length>14)return {mode:"plan",file:a[1].slice(14)};
 if(a[0]==="--apply"&&a.length===3&&a[1].startsWith("--review-file=")&&a[1].length>14&&a[2].startsWith("--expect-plan=")&&hex(a[2].slice(14)))return {mode:"apply",file:a[1].slice(14),expectedPlan:a[2].slice(14)};
 fail("NI251_INVALID_ARGUMENT");
}
export const preview=()=>({...base,ok:true,mode:"preview",status:"case_review_plan_ready",database_connections:0,database_writes:0,signal_records_changed:0,explicit_case_firm_required:true,case_signal_ids:CASES.map(x=>x.id),operator_attestation_required:true,apply_requires_exact_plan:true,apply_allowed:false});
export function failure(e,mode){
 const code=codes.has(e?.code)?e.code:"NI251_STARTUP_FAILED",uncertain=["NI251_COMMIT_UNCERTAIN","NI251_ROLLBACK_FAILED"].includes(code);
 return {...base,ok:false,mode,status:uncertain?"case_outcome_requires_verification":"case_review_stopped",code,database_connections:null,database_writes:uncertain?null:0,signal_records_changed:uncertain?null:0,apply_allowed:false};
}
export function validateReview(review,now=new Date()){
 if(!exact(review,["schema","firm_id","reviewer","attested_at","decisions"])||review.schema!==REVIEW_SCHEMA||review.firm_id!==CASE_FIRM||!text(review.reviewer,2,100)||!canonicalDate(review.attested_at)||Date.parse(review.attested_at)>now.getTime()||now.getTime()-Date.parse(review.attested_at)>7*86400000||!Array.isArray(review.decisions)||review.decisions.length!==CASES.length)fail("NI251_REVIEW_INVALID");
 let decisions=[];
 for(const c of CASES){
  const d=review.decisions.find(x=>x?.signal_id===c.id);
  if(!exact(d,["signal_id","row_sha256","relationships_sha256","disposition","basis","evidence_reference"])||!hex(d.row_sha256)||!hex(d.relationships_sha256)||!["manual_observation","acceptance_test","defer","retain_classified"].includes(d.disposition)||!text(d.evidence_reference,10,500))fail("NI251_REVIEW_INVALID");
  if(d.disposition==="defer"?d.basis!=="not_established":d.disposition==="retain_classified"?d.basis!=="existing_review":!["operator_firsthand_confirmation","documented_internal_record"].includes(d.basis))fail("NI251_REVIEW_INVALID");
  // Copy only exact, validated fields in deterministic order.
  decisions.push({signal_id:d.signal_id,row_sha256:d.row_sha256,relationships_sha256:d.relationships_sha256,disposition:d.disposition,basis:d.basis,evidence_reference:d.evidence_reference});
 }
 return {schema:REVIEW_SCHEMA,firm_id:CASE_FIRM,reviewer:review.reviewer,attested_at:review.attested_at,decisions};
}
const IDS=CASES.map(x=>x.id);
const projection="to_jsonb(s)::text AS row_json,(to_jsonb(s)-'signal_type'-'metadata')::text AS preserved_json,(COALESCE(s.metadata,'{}'::jsonb)-'ni251_evidence_classification')::text AS preserved_metadata_json";
const rowSql="/* NI251 case rows */ SELECT "+projection+" FROM public.political_signals s WHERE s.firm_id=$1 AND s.id=ANY($2::int[]) ORDER BY s.id";
const referenceSql="/* NI251 response refs */ SELECT id,firm_id,political_signal_id,workspace_id FROM public.narrative_rapid_responses WHERE political_signal_id=ANY($1::int[]) ORDER BY id LIMIT 101";
const wsSql="/* NI251 workspace refs */ SELECT id,firm_id FROM public.workspaces WHERE id=ANY($1::int[]) ORDER BY id";
const schemaSql=`/* NI251 case schema */ SELECT
 to_regclass('public.workspaces') IS NOT NULL AND
 to_regclass('public.narrative_rapid_responses') IS NOT NULL AND
 EXISTS(SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('public.political_signals') AND attname='workspace_id' AND format_type(atttypid,atttypmod)='integer' AND attnum>0 AND NOT attisdropped) AS valid`;
const updateSql=`/* NI251 case update */ UPDATE public.political_signals AS s
 SET signal_type=$3,metadata=COALESCE(s.metadata,'{}'::jsonb)||jsonb_build_object('ni251_evidence_classification',$4::jsonb)
 WHERE s.firm_id=$1 AND s.id=$2 AND s.signal_type='news' AND to_jsonb(s)::text=$5
 RETURNING ${projection}`;
const targetType=d=>d==="manual_observation"?"general":d==="acceptance_test"?"acceptance_test":null;
function isFullFlag(row){
 const m=row.metadata??{};
 return blank(row.url)&&blank(m.published_at)&&!["positive","negative","neutral"].includes(m.narrative_direction)&&blank(m.dedupe_key)&&blank(m.feed_url)&&blank(m.ingestion_method);
}
function readRow(raw,c,{allowClassified}){
 if(typeof raw?.row_json!=="string"||typeof raw.preserved_json!=="string"||typeof raw.preserved_metadata_json!=="string"||Buffer.byteLength(raw.row_json)>131072)fail("NI251_CASE_DRIFT");
 let row;try{row=JSON.parse(raw.row_json)}catch{fail("NI251_CASE_DRIFT")}
 if(!obj(row)||row.id!==c.id||row.firm_id!==CASE_FIRM||row.title!==c.title||typeof row.source!=="string"||row.source.trim().toLowerCase()!=="manual"||(c.workspace?!positive(row.workspace_id):row.workspace_id!==null)||!(row.metadata===null||obj(row.metadata))||!isFullFlag(row))fail("NI251_CASE_DRIFT");
 const mark=row.metadata?.[MARKER];
 if(row.signal_type==="news"){if(mark!==undefined)fail("NI251_CASE_DRIFT")}
 else if(!allowClassified||!exact(mark,["build","original_signal_type","original_row_sha256","original_metadata_was_null","disposition","basis","evidence_reference","reviewer","attested_at","independently_verified"])||mark.build!==BUILD||mark.original_signal_type!=="news"||typeof mark.original_metadata_was_null!=="boolean"||!hex(mark.original_row_sha256)||targetType(mark.disposition)!==row.signal_type||!["operator_firsthand_confirmation","documented_internal_record"].includes(mark.basis)||!text(mark.evidence_reference,10,500)||!text(mark.reviewer,2,100)||!canonicalDate(mark.attested_at)||mark.independently_verified!==false)fail("NI251_CASE_DRIFT");
 return {row,raw:raw.row_json,row_sha256:hash(raw.row_json),preserved_sha256:hash(raw.preserved_json),metadata_sha256:hash(raw.preserved_metadata_json)};
}
async function snapshot(c,{allowClassified=false}={}){
 const data=(await c.query(rowSql,[CASE_FIRM,IDS])).rows;
 if(!Array.isArray(data)||data.length!==CASES.length)fail("NI251_CASE_DRIFT");
 const rows=data.map((r,i)=>readRow(r,CASES[i],{allowClassified}));
 const refs=(await c.query(referenceSql,[IDS])).rows;
 if(!Array.isArray(refs)||refs.length>100||new Set(refs.map(r=>r.id)).size!==refs.length||refs.some(r=>!positive(r.id)||r.firm_id!==CASE_FIRM||!IDS.includes(r.political_signal_id)||r.workspace_id!==null&&!positive(r.workspace_id)))fail("NI251_RELATIONSHIP_INVALID");
 const workspaceIds=[...new Set([...rows.map(x=>x.row.workspace_id),...refs.map(x=>x.workspace_id)].filter(x=>x!==null))].sort((a,b)=>a-b);
 const workspaces=(await c.query(wsSql,[workspaceIds])).rows;
 if(!Array.isArray(workspaces)||workspaces.length!==workspaceIds.length||workspaces.some((w,i)=>w.id!==workspaceIds[i]||w.firm_id!==CASE_FIRM))fail("NI251_RELATIONSHIP_INVALID");
 for(const r of rows){
  const linked=refs.filter(x=>x.political_signal_id===r.row.id);
  const ws=[...new Set([r.row.workspace_id,...linked.map(x=>x.workspace_id)].filter(x=>x!==null))];
  r.relationships_sha256=digest({workspace:r.row.workspace_id,refs:linked,workspaces:workspaces.filter(w=>ws.includes(w.id))});
  r.response_references=linked.length;
 }
 return rows;
}
function safeRow(x){
 return {signal_id:x.row.id,title:x.row.title,source_label:x.row.source,stored_type:x.row.signal_type,workspace_linked:x.row.workspace_id!==null,response_references:x.response_references,row_sha256:x.row_sha256,relationships_sha256:x.relationships_sha256,disposition:x.row.metadata?.[MARKER]?.disposition??"pending_operator_review"};
}
function buildPlan(rows,review){
 for(const [i,r] of rows.entries()){
  const d=review.decisions[i];
  if(d.row_sha256!==r.row_sha256||d.relationships_sha256!==r.relationships_sha256||((r.row.signal_type!=="news")!==(d.disposition==="retain_classified")))fail("NI251_REVIEW_STALE");
 }
 const approved=review.decisions.filter(d=>targetType(d.disposition)!==null);
 return {plan_sha256:digest({build:BUILD,review}),approved,decisions:review.decisions.map(d=>({signal_id:d.signal_id,disposition:d.disposition,target_type:targetType(d.disposition)}))};
}
function plannedMarker(d,review,row){
 return {build:BUILD,original_signal_type:"news",original_row_sha256:d.row_sha256,original_metadata_was_null:row.metadata===null,disposition:d.disposition,basis:d.basis,evidence_reference:d.evidence_reference,reviewer:review.reviewer,attested_at:review.attested_at,independently_verified:false};
}
const inventory=async c=>validateInventory(one(await c.query(INVENTORY_SQL,[CASE_FIRM,DEFAULT_FEEDS])));
export async function runCase(pool,{mode,firmId,review:input,expectedPlan}){
 explicitCaseFirm(firmId);
 if(!["review","verify","plan","apply"].includes(mode))fail("NI251_INVALID_ARGUMENT");
 const review=["plan","apply"].includes(mode)?validateReview(input):null;
 if(mode==="apply"&&!hex(expectedPlan))fail("NI251_INVALID_ARGUMENT");
 const apply=mode==="apply";
 let c,begun=false,discard=false,committing=false;
 try{
  c=await pool.connect();
  try{await c.query(apply?"BEGIN ISOLATION LEVEL REPEATABLE READ READ WRITE":"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");begun=true}catch{discard=true;throw Error("begin")}
  for(const q of ["SET LOCAL statement_timeout='15s'","SET LOCAL lock_timeout='2s'","SET LOCAL row_security=off","SET LOCAL TIME ZONE 'UTC'","SET LOCAL search_path=pg_catalog,public"])await c.query(q);
  if(apply){await c.query("LOCK TABLE public.political_signals IN SHARE ROW EXCLUSIVE MODE");await c.query("LOCK TABLE public.workspaces,public.narrative_rapid_responses IN SHARE MODE")}
  const tx=one(await c.query("SELECT current_setting('transaction_read_only') AS read_only,current_setting('transaction_isolation') AS isolation,current_setting('TimeZone') AS timezone,current_setting('row_security') AS row_security"));
  if(tx.read_only!==(apply?"off":"on")||tx.isolation!=="repeatable read"||tx.timezone!=="UTC"||tx.row_security!=="off")fail("NI251_TRANSACTION_MISMATCH");
  if(one(await c.query(SCHEMA_SQL)).valid!==true||one(await c.query(schemaSql)).valid!==true)fail("NI251_SCHEMA_MISMATCH");
  await assertFirmExists(c,CASE_FIRM);
  if(!await checkIndex(c))fail("NI251_INDEX_REQUIRED");
  const rows=await snapshot(c,{allowClassified:true});
  const before=await inventory(c);
  const common={...base,ok:true,mode,database_connections:1,read_only_transaction_confirmed:!apply,index_verified:true,case_records:rows.map(safeRow),inventory_before:before,database_writes:0,signal_records_changed:0,apply_allowed:false};
  if(mode==="review"||mode==="verify"){
   const pending=rows.filter(x=>x.row.signal_type==="news");
   const template=pending.length?{schema:REVIEW_SCHEMA,firm_id:CASE_FIRM,reviewer:"",attested_at:null,decisions:rows.map(x=>({signal_id:x.row.id,row_sha256:x.row_sha256,relationships_sha256:x.relationships_sha256,disposition:x.row.signal_type==="news"?"pending":"retain_classified",basis:x.row.signal_type==="news"?null:"existing_review",evidence_reference:x.row.signal_type==="news"?"":"Preserve existing reviewed disposition."}))}:null;
   await c.query("ROLLBACK");begun=false;
   return {...common,status:pending.length?"case_evidence_review_required":"case_classification_verified",pending_records:pending.length,review_template:mode==="review"?template:null};
  }
  const plan=buildPlan(rows,review),n=plan.approved.length;
  if(!apply){await c.query("ROLLBACK");begun=false;return {...common,status:n?"case_reclassification_plan_ready":"case_deferred_no_changes",plan_sha256:plan.plan_sha256,decisions:plan.decisions,approved_records:n,apply_allowed:n>0}}
  if(plan.plan_sha256!==expectedPlan)fail("NI251_PLAN_MISMATCH");
  if(!n)fail("NI251_NOTHING_APPROVED");
  const expected=new Map();
  for(const r of rows){
   const d=review.decisions.find(x=>x.signal_id===r.row.id);
   if(targetType(d.disposition)===null){expected.set(r.row.id,r.row);continue}
   const type=targetType(d.disposition),marker=plannedMarker(d,review,r.row);
   const changed=one(await c.query(updateSql,[CASE_FIRM,r.row.id,type,JSON.stringify(marker),r.raw]));
   const want={...r.row,signal_type:type,metadata:{...(r.row.metadata??{}),[MARKER]:marker}};
   const result=readRow(changed,CASES.find(x=>x.id===r.row.id),{allowClassified:true});
   if(!isDeepStrictEqual(result.row,want)||result.preserved_sha256!==r.preserved_sha256||result.metadata_sha256!==r.metadata_sha256)fail("NI251_POSTCHECK_FAILED");
   expected.set(r.row.id,want);
  }
  const afterRows=await snapshot(c,{allowClassified:true}),after=await inventory(c);
  if(afterRows.some((r,i)=>!isDeepStrictEqual(r.row,expected.get(r.row.id))||r.relationships_sha256!==rows[i].relationships_sha256||r.preserved_sha256!==rows[i].preserved_sha256||r.metadata_sha256!==rows[i].metadata_sha256)||
   before.total!==after.total||before.news-after.news!==n||after.non_news-before.non_news!==n||before.fec_or_fundraising!==after.fec_or_fundraising||
   ISSUES.some(([k])=>before[k]-after[k]!==n)||!await checkIndex(c))fail("NI251_POSTCHECK_FAILED");
  committing=true;await c.query("COMMIT");begun=false;committing=false;
  return {...common,status:"case_reclassification_committed",plan_sha256:plan.plan_sha256,decisions:plan.decisions,case_records:afterRows.map(safeRow),inventory_after:after,database_writes:n,signal_records_changed:n,relationships_preserved:true,other_row_fields_preserved:true,stored_scores_unchanged:true,alerts_require_separate_monitor_record_run:true};
 }catch(e){
  if(committing){discard=true;fail("NI251_COMMIT_UNCERTAIN")}
  if(begun){try{await c.query("ROLLBACK");begun=false}catch{discard=true;fail("NI251_ROLLBACK_FAILED")}}
  fail(codes.has(e?.code)?e.code:"NI251_DB_FAILED");
 }finally{if(c)c.release(discard)}
}
