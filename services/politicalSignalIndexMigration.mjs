// An explicit, single-index migration, independent of the legacy pool-based
// migration runner. The same checked-out client owns every transaction step.
import { createHash } from "node:crypto";
import { CREATE_INDEX_SQL, INDEX_NAME, checkIndex, integrityError } from "./politicalSignalIntegrity.mjs";
const BASE={phase:"NI.1.2",build:"NI12-SIGNAL-INTEGRITY-1",database_record_writes:0,provider_requests:0,deployments:0,authorization_to_deploy:false};
const SCHEMA_SQL=`
SELECT
 to_regclass('public.political_signals') IS NOT NULL AND to_regclass('political_signals')=to_regclass('public.political_signals') AS signals_match,
 to_regclass('public.firms') IS NOT NULL AND to_regclass('firms')=to_regclass('public.firms') AS firms_match,
 (SELECT relkind='r' FROM pg_class WHERE oid=to_regclass('public.political_signals')) AS ordinary_signal_table,
 (SELECT atttypid='jsonb'::regtype FROM pg_attribute WHERE attrelid=to_regclass('public.political_signals') AND attname='metadata' AND NOT attisdropped) AS metadata_jsonb,
 EXISTS(SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attname='id'
 WHERE i.indrelid=to_regclass('public.firms') AND i.indisunique AND i.indisvalid AND i.indisready AND i.indpred IS NULL AND i.indnkeyatts=1 AND i.indkey[0]=a.attnum) AS unique_firm_id,
 to_regclass('public.${INDEX_NAME}') IS NOT NULL AS name_exists
`;
const SNAPSHOT_SQL=`
WITH eligible AS MATERIALIZED (
 SELECT firm_id, metadata->>'dedupe_key' AS key FROM public.political_signals
 WHERE firm_id>0 AND jsonb_typeof(metadata->'dedupe_key')='string' AND btrim(metadata->>'dedupe_key')<>''
),
dupes AS (SELECT firm_id,btrim(key) AS key,COUNT(*) AS n FROM eligible GROUP BY firm_id,btrim(key) HAVING COUNT(*)>1)
SELECT COUNT(*)::int AS total_rows,
 COUNT(*) FILTER(WHERE s.signal_type='news')::int AS news_rows,
 COUNT(*) FILTER(WHERE s.signal_type IS DISTINCT FROM 'news')::int AS non_news_rows,
 COUNT(*) FILTER(WHERE s.firm_id IS NULL OR s.firm_id<=0 OR NOT EXISTS (SELECT 1 FROM public.firms f WHERE f.id=s.firm_id))::int AS invalid_firm_rows,
 COUNT(*) FILTER(WHERE s.metadata ? 'dedupe_key' AND jsonb_typeof(s.metadata->'dedupe_key') IS DISTINCT FROM 'string')::int AS non_string_keys,
 COUNT(*) FILTER(WHERE s.metadata->>'dedupe_key'<>btrim(s.metadata->>'dedupe_key'))::int AS whitespace_keys,
 COUNT(*) FILTER(WHERE octet_length(s.metadata->>'dedupe_key')>2048)::int AS oversized_keys,
 (SELECT COUNT(*)::int FROM eligible) AS keyed_rows,
 (SELECT COUNT(*)::int FROM dupes) AS duplicate_groups,
 (SELECT COALESCE(SUM(n-1),0)::int FROM dupes) AS extra_rows,
 md5(COALESCE(string_agg(md5(to_jsonb(s)::text),'' ORDER BY s.id),'')) AS content_fingerprint
FROM public.political_signals s
`;
const fields=["total_rows","news_rows","non_news_rows","invalid_firm_rows","non_string_keys","whitespace_keys","oversized_keys","keyed_rows","duplicate_groups","extra_rows"];
function one(result){if(!Array.isArray(result?.rows)||result.rows.length!==1)throw integrityError("NI12_MIGRATION_INVALID_RESULT",503);return result.rows[0];}
function inventory(result){
 const s=one(result);
 if(fields.some(k=>!Number.isSafeInteger(s[k])||s[k]<0)||s.news_rows+s.non_news_rows!==s.total_rows||s.keyed_rows>s.total_rows||s.extra_rows>s.keyed_rows||
    s.duplicate_groups>s.extra_rows||!/^\w{32}$/.test(s.content_fingerprint||""))throw integrityError("NI12_MIGRATION_INVALID_COUNTS",503);
 return Object.fromEntries([...fields,"content_fingerprint"].map(k=>[k,s[k]]));
}
function digest(s){return createHash("sha256").update(JSON.stringify({schema:BASE.build,ddl:CREATE_INDEX_SQL,snapshot:s})).digest("hex");}
function publicCounts(s){const {content_fingerprint,...counts}=s;return counts;}
function blockers(s){return ["invalid_firm_rows","non_string_keys","whitespace_keys","oversized_keys","duplicate_groups","extra_rows"].filter(k=>s[k]!==0);}
export async function runIndexMigration(pool,{mode,expectedPlan}={}){
 if(!["preview","verify","apply"].includes(mode)||mode==="apply"&&!/^[0-9a-f]{64}$/.test(expectedPlan||"")||mode!=="apply"&&expectedPlan!==undefined)
  throw integrityError("NI12_MIGRATION_INVALID_ARGUMENT");
 let c,begun=false,destroy=false,stage="connect";
 try{
  c=await pool.connect();
  stage="begin";await c.query(mode==="apply"?"BEGIN ISOLATION LEVEL REPEATABLE READ READ WRITE":"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");begun=true;
  stage="settings";
  await c.query("SET LOCAL statement_timeout='15s'");
  await c.query("SET LOCAL lock_timeout='2s'");
  // Never accept a row-security-filtered count as the full migration inventory.
  // PostgreSQL errors rather than bypasses policy for an unprivileged role.
  await c.query("SET LOCAL row_security=off");
  if(mode==="apply"){
   stage="lock";await c.query("LOCK TABLE public.firms,public.political_signals IN SHARE MODE");
  }
  stage="transaction";const tx=one(await c.query("SELECT current_setting('transaction_read_only') AS read_only"));
  if(tx.read_only!==(mode==="apply"?"off":"on"))throw integrityError("NI12_MIGRATION_TRANSACTION_MISMATCH",503);
  stage="schema";const schema=one(await c.query(SCHEMA_SQL));
  if(["signals_match","firms_match","ordinary_signal_table","metadata_jsonb","unique_firm_id"].some(k=>schema[k]!==true))throw integrityError("NI12_MIGRATION_SCHEMA_MISMATCH",503);
  const installed=schema.name_exists===true;
  if(installed&&!(await checkIndex(c)))throw integrityError("NI12_MIGRATION_INDEX_NAME_CONFLICT",503);
  stage="inventory";const before=inventory(await c.query(SNAPSHOT_SQL));
  const plan=digest(before),blocked=blockers(before);
  if(mode==="verify"){
   if(!installed||blocked.length)throw integrityError("NI12_MIGRATION_VERIFY_FAILED",503);
   await c.query("ROLLBACK");begun=false;
   return {...BASE,ok:true,mode,status:"index_verified_read_only",index_name:INDEX_NAME,inventory:publicCounts(before),schema_changes:0,read_only_transaction_confirmed:true};
  }
  if(mode==="preview"){
   await c.query("ROLLBACK");begun=false;
   return {...BASE,ok:blocked.length===0,mode,status:blocked.length?"preflight_blocked":installed?"index_already_installed":"index_plan_ready",index_name:INDEX_NAME,
    plan_sha256:plan,inventory:publicCounts(before),blockers:blocked,index_installed:installed,schema_changes:0,apply_allowed:!installed&&!blocked.length,read_only_transaction_confirmed:true};
  }
  stage="plan_pin";
  if(installed||blocked.length||plan!==expectedPlan)throw integrityError("NI12_MIGRATION_PLAN_CHANGED",409);
  stage="index_create";await c.query(CREATE_INDEX_SQL);
  stage="preservation";const after=inventory(await c.query(SNAPSHOT_SQL));
  if(JSON.stringify(before)!==JSON.stringify(after)||!(await checkIndex(c)))throw integrityError("NI12_MIGRATION_PRESERVATION_FAILED",503);
  stage="commit";await c.query("COMMIT");begun=false;
  return {...BASE,ok:true,mode,status:"index_committed_records_preserved",index_name:INDEX_NAME,plan_sha256:plan,inventory:publicCounts(after),existing_records_preserved:true,schema_changes:1};
 }catch(e){
  return {...BASE,ok:false,mode,status:"migration_stopped",stage,code:/^NI12_[A-Z_]+$/.test(e?.code||"")?e.code:"NI12_MIGRATION_FAILED",
    database_error_code:/^[A-Z0-9_]{1,40}$/.test(e?.code||"")&&!/^NI12_/.test(e.code)?e.code:null,
    schema_changes:stage==="commit"?null:0,commit_outcome_uncertain:stage==="commit"};
 }finally{
  if(begun){try{await c.query("ROLLBACK")}catch{destroy=true}}
  if(c)c.release(destroy);
 }
}
