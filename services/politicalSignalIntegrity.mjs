// Shared NI.1.2 tenant and ingestion boundary. No database or provider import.
export const INDEX_NAME = "ux_political_signals_firm_dedupe_ni12";
export const INDEX_PREDICATE = "firm_id > 0 AND jsonb_typeof(metadata->'dedupe_key') = 'string' AND btrim(metadata->>'dedupe_key') <> ''";
export const INDEX_KEYS = "(firm_id, (metadata->>'dedupe_key'))";
export const CREATE_INDEX_SQL = `CREATE UNIQUE INDEX ${INDEX_NAME} ON public.political_signals ${INDEX_KEYS} WHERE ${INDEX_PREDICATE}`;
export const ATOMIC_INSERT_SQL = `
 INSERT INTO public.political_signals
 (firm_id,workspace_id,signal_type,source,title,summary,state,county,severity,signal_score,risk,url,metadata,observed_at,created_at,updated_at)
 VALUES ($1,NULL,$2,$3,$4,$5,$6,NULL,$7,$8,$9,$10,$11::jsonb,COALESCE($12::timestamptz,NOW()) AT TIME ZONE 'UTC',NOW(),NOW())
 ON CONFLICT ${INDEX_KEYS} WHERE ${INDEX_PREDICATE} DO NOTHING
 RETURNING id
`;
export function integrityError(code,statusCode=400) {
 return Object.assign(new Error(code),{code,statusCode});
}
export function positiveFirmId(value) {
 if((typeof value!=="number"&&typeof value!=="string")||!/^\d+$/.test(String(value))||
    !Number.isSafeInteger(Number(value))||Number(value)<1||Number(value)>2147483647)
   throw integrityError("NI12_EXPLICIT_FIRM_REQUIRED",403);
 return Number(value);
}
export function boundedLimit(value=undefined, fallback, max) {
 if(value===undefined)return fallback;
 if((typeof value!=="number"&&typeof value!=="string")||!/^\d+$/.test(String(value))||
     !Number.isSafeInteger(Number(value))||Number(value)<1||Number(value)>max)
   throw integrityError("NI12_INVALID_LIMIT");
 return Number(value);
}
export async function assertFirmExists(db,value) {
 const firmId=positiveFirmId(value);
 const r=await db.query("SELECT id FROM public.firms WHERE id=$1 LIMIT 1",[firmId]);
 if(r.rows?.length!==1||Number(r.rows[0].id)!==firmId)throw integrityError("NI12_FIRM_NOT_FOUND",403);
 return firmId;
}
const INDEX_INFO_SQL=`
SELECT i.indisvalid AND i.indisready AND i.indisunique AND i.indimmediate AND i.indnkeyatts=2 AND i.indnatts=2 AS valid,
       am.amname, pg_get_indexdef(i.indexrelid,1,true) AS first_key,
       pg_get_indexdef(i.indexrelid,2,true) AS second_key,
       pg_get_expr(i.indpred,i.indrelid) AS predicate
FROM pg_index i JOIN pg_class ic ON ic.oid=i.indexrelid JOIN pg_am am ON am.oid=ic.relam
WHERE i.indrelid=to_regclass('public.political_signals') AND i.indexrelid=to_regclass('public.${INDEX_NAME}')
`;
// pg_get_expr and pg_get_indexdef add parentheses and explicit text casts.
function normalized(s) {return typeof s==="string"?s.replace(/::text\b/g,"").replace(/[\s()]/g,""):"";}
export function indexMatches(row) {
 return row?.valid===true && row.amname==="btree" && normalized(row.first_key)==="firm_id" &&
 normalized(row.second_key)==="metadata->>'dedupe_key'" && normalized(row.predicate)===normalized(INDEX_PREDICATE);
}
export async function checkIndex(db) {
 const r=await db.query(INDEX_INFO_SQL);
 return r.rows?.length===1&&indexMatches(r.rows[0]);
}
export async function requireIndex(db) {
 if(!(await checkIndex(db)))throw integrityError("NI12_DEDUPE_INDEX_REQUIRED",503);
}
export function safeArticleUrl(raw) {
 if(typeof raw!=="string"||raw.length>4096||/[\u0000-\u0020\u007f]/.test(raw))return null;
 try {
   const url=new URL(raw);
   return ["http:","https:"].includes(url.protocol)&&url.hostname&&!url.username&&!url.password?raw:null;
 }catch{return null;}
}
const reserved=new Set(["ni251_evidence_classification","dedupe_key","feed_url","narrative_direction","negative_terms","positive_terms","issue_terms","published_at","classification_method","source_table","candidate_id","candidate_name","cycle","amount","amount_available","raw","workspace_match","source_observed_at","ingestion_method"]);
// Manual intake cannot manufacture a public RSS record or a reviewed acceptance fixture.
export function manualSignalType(value) {
 const type=String(value??"").trim()||"general";
 if(["news","acceptance_test"].includes(type.toLowerCase())){
  const e=integrityError("NI12_MANUAL_SIGNAL_TYPE_NOT_ALLOWED");
  e.message="Use a manual non-news signal type. Published news must enter through the news ingestion workflow.";
  throw e;
 }
 return type;
}
export function manualMetadata(value) {
 if(value===undefined||value===null)return {};
 if(typeof value!=="object"||Array.isArray(value)||Object.keys(value).some(k=>reserved.has(k)||k==="__proto__"||k==="constructor"||k==="prototype"))
  throw integrityError("NI12_RESERVED_OR_INVALID_METADATA");
 if(Buffer.byteLength(JSON.stringify(value),"utf8")>16384)throw integrityError("NI12_METADATA_TOO_LARGE");
 return value;
}
export async function insertAtomically(db,firmId,row) {
 const id=positiveFirmId(firmId);
 const key=row.metadata?.dedupe_key;
 if(typeof key!=="string"||!key||key!==key.trim()||Buffer.byteLength(key,"utf8")>2048)
   throw integrityError("NI12_INVALID_DEDUPE_KEY");
 const values=[id,row.signal_type,row.source,row.title,row.summary,row.state,row.severity,row.signal_score,row.risk,row.url??null,JSON.stringify(row.metadata),row.observed_at??null];
 const r=await db.query(ATOMIC_INSERT_SQL,values);
 if(!Array.isArray(r.rows)||r.rows.length>1)throw integrityError("NI12_INVALID_INSERT_RESULT",503);
 return r.rows.length===1;
}
export function safeRouteCode(error) {
 return /^NI12_[A-Z_]+$/.test(error?.code||"")?error.code:"NI12_REQUEST_FAILED";
}
export function ingestionHttpStatus(result) {
 return result.ok?200:result.status==="partial_failure"?502:503;
}
