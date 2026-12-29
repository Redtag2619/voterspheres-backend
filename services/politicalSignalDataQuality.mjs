// NI.2.5: bounded, operator-only, read-only evidence review.
// No article retrieval, source attribution inference, approval, ingestion, or repairs.
import { positiveFirmId, assertFirmExists, checkIndex, INDEX_NAME, safeArticleUrl } from "./politicalSignalIntegrity.mjs";
import { SCHEMA_SQL, INVENTORY_SQL, validateInventory, FEED_IDS } from "./politicalSignalReliability.mjs";
import { DEFAULT_FEEDS } from "./politicalSignalNewsCore.mjs";

const BASE=Object.freeze({phase:"NI.2.5",build:"NI25-NEWS-DATA-QUALITY-1",schema:"ni25-news-data-quality-v1",database_writes:0,schema_changes:0,signal_records_changed:0,alert_records_changed:0,source_network_requests:0,provider_requests:0,automatic_repairs:0,automatic_ingestion_performed:false,deployments:0,authorization_to_deploy:false,source_content_independently_verified:false});
const ERRORS=new Set(["NI25_INVALID_ARGUMENT","NI25_EXPLICIT_FIRM_REQUIRED","NI25_DATABASE_CONFIG_REQUIRED","NI25_FIRM_NOT_FOUND","NI25_NOT_READ_ONLY","NI25_SCHEMA_MISMATCH","NI25_BAD_RESULT","NI25_BAD_COUNTS","NI25_DB_READ_FAILED","NI25_ROLLBACK_FAILED","NI25_STARTUP_FAILED","NI25_FEED_CONFIGURATION_INVALID"]);
function fail(code){throw Object.assign(Error(code),{code});}
export const PAGE_SIZE=50;
export const ISSUES=Object.freeze([
 ["news_missing_link","Obtain the exact article URL from attributable source evidence."],
 ["news_missing_publication_metadata","Obtain the actual publisher publication date; do not substitute the observation or creation date."],
 ["news_unclassified","Assess the documented source; a missing classification is not neutral."],
 ["news_missing_key","Establish original record provenance and a supported deduplication rule; check tenant-wide conflicts before any repair."],
 ["news_without_feed_tag","Establish the original approved feed from ingestion evidence; do not assign a feed to manual or unknown records."]
].map(x=>Object.freeze(x)));
const PROVENANCE=["stored_approved_rss_method","stored_other_method","no_stored_method"];
function uint(v,max=Number.MAX_SAFE_INTEGER){
 if((typeof v!=="number"&&!(typeof v==="string"&&/^(0|[1-9]\d*)$/.test(v)))||!Number.isSafeInteger(Number(v))||Number(v)<0||Number(v)>max)fail("NI25_BAD_COUNTS");
 return Number(v);
}
export function explicitFirm(v){try{return positiveFirmId(v)}catch{fail("NI25_EXPLICIT_FIRM_REQUIRED")}}
export function parseArgs(args){
 if(args.length===1&&args[0]==="--preview")return {mode:"preview",review:false,afterId:0};
 if(args.length===1&&args[0]==="--audit")return {mode:"audit",review:false,afterId:0};
 if(args[0]==="--review"&&(args.length===1||args.length===2&&/^--after-id=(0|[1-9]\d*)$/.test(args[1]))){
  const n=args.length===1?0:Number(args[1].slice(11));
  if(Number.isSafeInteger(n)&&n>=0&&n<=2147483647)return {mode:"audit",review:true,afterId:n};
 }
 fail("NI25_INVALID_ARGUMENT");
}
export function previewReport(){return {...BASE,ok:true,mode:"preview",status:"read_only_quality_audit_plan_ready",database_connections:0,live_inventory_performed:false,firm_required:true,aggregate_by_default:true,private_review_opt_in:true,review_page_size:PAGE_SIZE,repair_supported:false,issue_codes:ISSUES.map(x=>x[0])};}
export function failureReport(e){return {...BASE,ok:false,status:"quality_audit_stopped",code:ERRORS.has(e?.code)?e.code:"NI25_STARTUP_FAILED",database_connections:null,live_inventory_performed:false};}
function one(r){if(!Array.isArray(r?.rows)||r.rows.length!==1||!r.rows[0])fail("NI25_BAD_RESULT");return r.rows[0];}
export const TITLE_SCHEMA_SQL=`/* NI25 review title schema */
SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('public.political_signals') AND attname='title' AND attnum>0 AND NOT attisdropped AND format_type(atttypid,atttypmod)='text') AS valid`;
// Exactly the five NI21 missing-field conditions, not a claim of independent evidence validation.
const FLAGS=`WITH flagged AS MATERIALIZED (
 SELECT id,firm_id,
   (CASE WHEN NULLIF(btrim(url),'') IS NULL THEN 1 ELSE 0 END
   + CASE WHEN NULLIF(btrim(metadata->>'published_at'),'') IS NULL THEN 2 ELSE 0 END
   + CASE WHEN metadata->>'narrative_direction' IS NULL OR metadata->>'narrative_direction' NOT IN ('positive','negative','neutral') THEN 4 ELSE 0 END
   + CASE WHEN NULLIF(btrim(metadata->>'dedupe_key'),'') IS NULL THEN 8 ELSE 0 END
   + CASE WHEN NULLIF(btrim(metadata->>'feed_url'),'') IS NULL THEN 16 ELSE 0 END)::int AS mask,
   CASE WHEN metadata->>'ingestion_method'='approved_rss_ni12' AND jsonb_typeof(metadata->'ingestion_method')='string' THEN 'stored_approved_rss_method'
        WHEN NULLIF(btrim(metadata->>'ingestion_method'),'') IS NULL THEN 'no_stored_method'
        ELSE 'stored_other_method' END AS provenance,
   COALESCE(lower(btrim(source))='manual',false) AS manual_label
 FROM public.political_signals WHERE firm_id=$1 AND signal_type='news'
)`;
export const OVERLAP_SQL=`/* NI25 overlap */
${FLAGS}
SELECT mask,provenance,manual_label,COUNT(*)::bigint AS n
FROM flagged GROUP BY mask,provenance,manual_label ORDER BY mask,provenance,manual_label`;
export const REVIEW_SQL=`/* NI25 private review */
${FLAGS}, eligible AS (
 SELECT *,COUNT(*) OVER()::bigint AS remaining FROM flagged WHERE mask>0 AND id>$2
 ORDER BY id LIMIT $3
)
SELECT e.id,e.firm_id,e.mask,e.provenance,e.manual_label,e.remaining,
 left(p.title,400) AS title,COALESCE(length(p.title)>400,false) AS title_truncated,
 left(p.source,160) AS source,COALESCE(length(p.source)>160,false) AS source_truncated,
 CASE WHEN length(p.url)<=4096 THEN p.url END AS url,
 CASE WHEN length(p.metadata->>'published_at')<=64 AND jsonb_typeof(p.metadata->'published_at')='string' THEN p.metadata->>'published_at' END AS publication,
 CASE WHEN p.metadata->>'narrative_direction' IN ('positive','negative','neutral') THEN p.metadata->>'narrative_direction' END AS direction,
 array_position($4::text[],NULLIF(btrim(p.metadata->>'feed_url'),'')) AS feed_position
FROM eligible e JOIN public.political_signals p ON p.id=e.id AND p.firm_id=e.firm_id
ORDER BY e.id`;

function issueList(mask){return ISSUES.filter((_,i)=>mask&(1<<i)).map(x=>x[0]);}
function groupingKey(mask,provenance,manual){return JSON.stringify([mask,provenance,manual]);}
export function reconcileOverlap(rows,inventory){
 if(!Array.isArray(rows)||rows.length>32*3*2)fail("NI25_BAD_RESULT");
 const seen=new Set(),patterns=new Map(),counts=Object.fromEntries(ISSUES.map(x=>[x[0],0]));
 const provenance=Object.fromEntries(PROVENANCE.map(x=>[x,{news:0,affected:0}]));
 let total=0,affected=0,manual=0,manualAffected=0,observations=0;
 for(const r of rows){
  if(!r||!Number.isInteger(r.mask)||r.mask<0||r.mask>31||!PROVENANCE.includes(r.provenance)||typeof r.manual_label!=="boolean")fail("NI25_BAD_RESULT");
  const k=groupingKey(r.mask,r.provenance,r.manual_label),n=uint(r.n,inventory.news);
  if(!n||seen.has(k))fail("NI25_BAD_COUNTS");
  seen.add(k);
  total+=n;if(total>inventory.news)fail("NI25_BAD_COUNTS");
  provenance[r.provenance].news+=n;if(r.manual_label)manual+=n;
  if(r.mask){
   affected+=n;provenance[r.provenance].affected+=n;if(r.manual_label)manualAffected+=n;
   for(const code of issueList(r.mask)){counts[code]+=n;observations+=n;}
   patterns.set(r.mask,(patterns.get(r.mask)||0)+n);
  }
 }
 if(total!==inventory.news||ISSUES.some(([k])=>counts[k]!==inventory[k]))fail("NI25_BAD_COUNTS");
 return {news_records:total,affected_news_records:affected,news_records_without_these_five_flags:total-affected,missing_field_observations:observations,issue_counts:counts,overlap_patterns:[...patterns].sort((a,b)=>a[0]-b[0]).map(([mask,n])=>({issues:issueList(mask),records:n})),stored_method_labels:provenance,manual_source_label:{news:manual,affected:manualAffected}};
}
function fieldText(v,max){
 if(v===null)return null;
 if(typeof v!=="string"||[...v].length>max)fail("NI25_BAD_RESULT");
 return v;
}
// No credentials or query/fragment values in exported review. No network validation.
function urlInfo(raw,missing){
 if(missing)return {status:"missing",stored_url:null};
 const url=safeArticleUrl(raw);
 if(!url)return {status:"present_but_not_safe_to_export",stored_url:null};
 const parsed=new URL(url);
 if(parsed.search||parsed.hash||url.includes("?")||url.includes("#"))return {status:"present_with_query_or_fragment_withheld",stored_url:null};
 return {status:"present_unverified",stored_url:url};
}
function publicationInfo(raw,missing){
 if(missing)return {status:"missing",stored_value:null};
 // Only canonical ISO dates are exported; other stored values are neither guessed nor independently validated.
 if(typeof raw==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(raw)){
  const d=new Date(raw);
  if(Number.isFinite(d.getTime())&&d.toISOString()===raw)return {status:"stored_iso_timestamp_unverified",stored_value:raw};
 }
 return {status:"present_unvalidated",stored_value:null};
}
export function reviewPage(rows,firm,afterId,summary){
 if(!Array.isArray(rows)||rows.length>PAGE_SIZE)fail("NI25_BAD_RESULT");
 let last=afterId,remaining=rows.length?uint(rows[0]?.remaining,summary.affected_news_records):0;
 if(rows.length!==Math.min(PAGE_SIZE,remaining)||(afterId===0&&remaining!==summary.affected_news_records))fail("NI25_BAD_COUNTS");
 const items=rows.map(r=>{
  if(!r||r.firm_id!==firm||!Number.isInteger(r.id)||r.id<=last||r.id>2147483647||!Number.isInteger(r.mask)||r.mask<1||r.mask>31||!PROVENANCE.includes(r.provenance)||typeof r.manual_label!=="boolean"||typeof r.title_truncated!=="boolean"||typeof r.source_truncated!=="boolean"||uint(r.remaining)!==remaining)fail("NI25_BAD_RESULT");
  last=r.id;
  const issues=issueList(r.mask),feed=r.feed_position;
  if(!summary.overlap_patterns.some(p=>p.issues.join("|")===issues.join("|"))||feed!==null&&(!Number.isInteger(feed)||feed<1||feed>FEED_IDS.length)||((r.mask&16)!==0&&feed!==null)||((r.mask&4)!==0?r.direction!==null:!["positive","negative","neutral"].includes(r.direction)))fail("NI25_BAD_RESULT");
  return {signal_id:r.id,title:fieldText(r.title,400),title_truncated:r.title_truncated,source_label:fieldText(r.source,160),source_label_truncated:r.source_truncated,
   provenance_label:r.provenance,manual_source_label:r.manual_label,issues,
   stored_evidence:{article_link:urlInfo(r.url,Boolean(r.mask&1)),publication:publicationInfo(r.publication,Boolean(r.mask&2)),classification:r.direction,dedupe_key_present:!(r.mask&8),feed_tag_status:r.mask&16?"missing":feed===null?"other_stored_tag":"stored_allowlisted_tag",feed_id:feed===null?null:FEED_IDS[feed-1]},
   review_requirements:ISSUES.filter(([k])=>issues.includes(k)).map(([issue,requirement])=>({issue,requirement})),disposition:"pending_evidence_review",repair_authorized:false};
 });
 return {private_operator_review:true,contains_stored_titles_and_source_labels:true,page_size:PAGE_SIZE,after_id:afterId,remaining_at_cursor:remaining,returned:items.length,has_more:remaining>items.length,next_after_id:remaining>items.length?last:null,items};
}
export async function readQuality(pool,firmValue,{review=false,afterId=0}={}){
 const firm=explicitFirm(firmValue);
 if(typeof review!=="boolean"||!Number.isInteger(afterId)||afterId<0||afterId>2147483647||(!review&&afterId!==0))fail("NI25_INVALID_ARGUMENT");
 if(DEFAULT_FEEDS.length!==FEED_IDS.length||new Set(DEFAULT_FEEDS).size!==FEED_IDS.length)fail("NI25_FEED_CONFIGURATION_INVALID");
 let c,begun=false,discard=false;
 try{
  c=await pool.connect();
  // If BEGIN outcome is uncertain, discard the connection rather than return it to the pool.
  try{await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");begun=true;}catch{discard=true;throw Error("begin");}
  for(const sql of ["SET LOCAL statement_timeout='15s'","SET LOCAL lock_timeout='2s'","SET LOCAL row_security=off","SET LOCAL TIME ZONE 'UTC'","SET LOCAL search_path=pg_catalog,public"])await c.query(sql);
  const tx=one(await c.query("SELECT current_setting('transaction_read_only') AS read_only, current_setting('transaction_isolation') AS isolation, current_setting('TimeZone') AS timezone, current_setting('row_security') AS row_security"));
  if(tx.read_only!=="on"||tx.isolation!=="repeatable read"||tx.timezone!=="UTC"||tx.row_security!=="off")fail("NI25_NOT_READ_ONLY");
  if(one(await c.query(SCHEMA_SQL)).valid!==true||review&&one(await c.query(TITLE_SCHEMA_SQL)).valid!==true)fail("NI25_SCHEMA_MISMATCH");
  try{await assertFirmExists(c,firm)}catch(e){if(e?.code==="NI12_FIRM_NOT_FOUND")fail("NI25_FIRM_NOT_FOUND");throw e;}
  const indexValid=await checkIndex(c);
  let inventory;
  try{inventory=validateInventory(one(await c.query(INVENTORY_SQL,[firm,DEFAULT_FEEDS])));}catch(e){if(e?.code==="NI21_BAD_COUNTS")fail("NI25_BAD_COUNTS");throw e;}
  const quality=reconcileOverlap((await c.query(OVERLAP_SQL,[firm])).rows,inventory);
  const page=review?reviewPage((await c.query(REVIEW_SQL,[firm,afterId,PAGE_SIZE,DEFAULT_FEEDS])).rows,firm,afterId,quality):null;
  try{await c.query("ROLLBACK");begun=false;}catch{discard=true;fail("NI25_ROLLBACK_FAILED");}
  return {...BASE,ok:true,status:!indexValid?"dedupe_index_attention_required":quality.affected_news_records?"evidence_review_required":"no_targeted_missing_fields_found",mode:review?"private_review":"read_only_audit",generated_at:new Date().toISOString(),scope:"explicit_authorized_firm_only",database_connections:1,read_only_transaction_confirmed:true,live_inventory_performed:true,same_snapshot_counts_reconciled:true,
   index:{name:INDEX_NAME,verified:indexValid},inventory,quality,review_queue:page,repairs_supported:false,interpretation:{
    targeted_conditions:"Only the five NI21 missing-field flags are in the review queue; a present field may still be incorrect.",
    provenance:"Stored method and manual source labels are assertions in existing records, not independently verified provenance. Unknown or manual records must never be assigned an invented feed.",
    review:"The optional page is private, bounded and unapproved. No raw metadata, summaries or dedupe key values are exported. Each page is a separate read-only snapshot.",
    resolution:"No alert is cleared and no record is modified. A later evidence-backed repair plan must be explicitly approved; unsupported fields remain unresolved."}};
 }catch(e){fail(ERRORS.has(e?.code)?e.code:"NI25_DB_READ_FAILED");}
 finally{
  if(begun)try{await c.query("ROLLBACK")}catch{discard=true;}
  if(c)c.release(discard);
 }
}
