// Explicit NI.2.2 additive operational ledger. Never alters historical intelligence.
import { createHash } from "node:crypto";
import { checkIndex } from "./politicalSignalIntegrity.mjs";
export const TABLE="public.political_signal_ingestion_runs_ni22";
export const HISTORY_INDEX="idx_political_ingestion_history_ni22";
export const PHASE="NI.2.2", BUILD="NI22-PERSISTENT-INGESTION-HISTORY-1";
export const base=Object.freeze({phase:PHASE,build:BUILD,signal_records_changed:0,provider_requests:0,deployments:0,authorization_to_deploy:false});
const fail=code=>{throw Object.assign(Error(code),{code,statusCode:503})};
export const COLUMNS=Object.freeze([
 ["firm_id","integer",true],["run_id","uuid",true],["kind","text",true],
 ["started_at","timestamp with time zone",true],["completed_at","timestamp with time zone",false],
 ["requested_limit","integer",true],["requested_feeds","jsonb",true],["outcome","jsonb",false]
]);
export const CONSTRAINTS=Object.freeze([
 ["ni22_ingestion_pk","p","PRIMARY KEY (firm_id, run_id)"],
 ["ni22_ingestion_firm_fk","f","FOREIGN KEY (firm_id) REFERENCES public.firms(id) ON DELETE CASCADE"],
 ["ni22_ingestion_positive_firm","c","CHECK (firm_id > 0)"],
 ["ni22_ingestion_kind","c","CHECK (kind = 'news' OR kind = 'fec')"],
 ["ni22_ingestion_limit","c","CHECK (requested_limit >= 1 AND requested_limit <= 1000)"],
 ["ni22_ingestion_feed_array","c","CHECK (jsonb_typeof(requested_feeds) = 'array')"],
 ["ni22_ingestion_feed_bound","c","CHECK (jsonb_array_length(requested_feeds) <= 4)"],
 ["ni22_ingestion_finished","c","CHECK ((completed_at IS NULL AND outcome IS NULL) OR (completed_at IS NOT NULL AND outcome IS NOT NULL))"],
 ["ni22_ingestion_time","c","CHECK (completed_at >= started_at)"],
 ["ni22_ingestion_outcome","c","CHECK (jsonb_typeof(outcome) = 'object')"]
]);
export const CREATE_TABLE_SQL=`CREATE TABLE ${TABLE} (
 firm_id integer NOT NULL,
 run_id uuid NOT NULL,
 kind text NOT NULL,
 started_at timestamptz NOT NULL,
 completed_at timestamptz,
 requested_limit integer NOT NULL,
 requested_feeds jsonb NOT NULL,
 outcome jsonb,
 ${CONSTRAINTS.map(([name,,ddl])=>"CONSTRAINT "+name+" "+ddl).join(",\n ")}
)`;
export const CREATE_INDEX_SQL=`CREATE INDEX ${HISTORY_INDEX} ON ${TABLE} USING btree (firm_id, kind, started_at DESC, run_id DESC)`;
export const PREFLIGHT_SQL=`/* NI22 migration preflight */
SELECT current_database() AS db_name,current_user AS db_user,
       COALESCE(inet_server_addr()::text,'local_socket') AS server_address,
       COALESCE(inet_server_port(),0) AS server_port,
       to_regclass('public.firms')::oid::text AS firm_oid,
       to_regclass('public.political_signals')::oid::text AS signal_oid,
       to_regclass('${TABLE}') IS NOT NULL AS history_exists,
       to_regclass('public.${HISTORY_INDEX}') IS NOT NULL AS history_index_exists,
       to_regclass('public.ni22_ingestion_pk') IS NOT NULL AS pk_name_exists,
       EXISTS(SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid
         WHERE c.oid=to_regclass('public.firms') AND c.relkind='r' AND a.attname='id' AND a.attnotnull
         AND NOT a.attisdropped AND a.atttypid='integer'::regtype
         AND EXISTS(SELECT 1 FROM pg_catalog.pg_index i WHERE i.indrelid=c.oid AND i.indisunique AND i.indisvalid
         AND i.indisready AND i.indimmediate AND i.indpred IS NULL AND i.indnkeyatts=1 AND i.indkey[0]=a.attnum)) AS firm_key_valid`;
const REL_SQL=`/* NI22 history relation */
SELECT c.relkind='r' AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity AND NOT c.relhasrules
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal)
 AS valid
FROM pg_catalog.pg_class c WHERE c.oid=to_regclass('${TABLE}')`;
const COL_SQL=`/* NI22 history columns */
SELECT a.attname AS name,format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull AS required,
 a.atthasdef OR a.attidentity<>'' OR a.attgenerated<>'' AS unexpected_default
FROM pg_catalog.pg_attribute a WHERE a.attrelid=to_regclass('${TABLE}') AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`;
const CON_SQL=`/* NI22 history constraints */
SELECT conname AS name,contype AS type,convalidated AS validated,condeferrable AS deferrable,
 pg_get_constraintdef(oid,true) AS definition
FROM pg_catalog.pg_constraint WHERE conrelid=to_regclass('${TABLE}') AND contype IN ('p','f','c','u','x') ORDER BY conname`;
const IDX_SQL=`/* NI22 history index */
SELECT i.indisvalid AND i.indisready AND i.indislive AND NOT i.indisunique AND i.indpred IS NULL
 AND i.indnkeyatts=4 AND i.indnatts=4 AS valid,pg_get_indexdef(i.indexrelid) AS definition
FROM pg_catalog.pg_index i WHERE i.indrelid=to_regclass('${TABLE}') AND i.indexrelid=to_regclass('public.${HISTORY_INDEX}')`;
const one=r=>{if(!Array.isArray(r?.rows)||r.rows.length!==1||!r.rows[0])fail("NI22_INVALID_SCHEMA_RESULT");return r.rows[0];};
// PostgreSQL adds text casts and redundant grouping; names/types/validated flags
// are independently checked. No user-supplied SQL, identifiers or constraints.
const norm=s=>typeof s==="string"?s.replace(/::text\b/g,"").replace(/public\./g,"").replace(/[\s()]/g,""):"";
export async function checkHistorySchema(db){
 const rel=(await db.query(REL_SQL)).rows;
 if(!Array.isArray(rel)||rel.length!==1||rel[0].valid!==true)return false;
 const cols=(await db.query(COL_SQL)).rows;
 if(!Array.isArray(cols)||cols.length!==COLUMNS.length||cols.some((r,i)=>r.name!==COLUMNS[i][0]||r.type!==COLUMNS[i][1]||r.required!==COLUMNS[i][2]||r.unexpected_default!==false))return false;
 const constraints=(await db.query(CON_SQL)).rows;
 if(!Array.isArray(constraints)||constraints.length!==CONSTRAINTS.length)return false;
 const mapped=new Map(constraints.map(r=>[r.name,r]));
 if(mapped.size!==CONSTRAINTS.length||CONSTRAINTS.some(([name,type,def])=>{const r=mapped.get(name);return !r||r.type!==type||r.validated!==true||r.deferrable!==false||norm(r.definition)!==norm(def)}))return false;
 const ix=(await db.query(IDX_SQL)).rows;
 return Array.isArray(ix)&&ix.length===1&&ix[0].valid===true&&norm(ix[0].definition)===norm(CREATE_INDEX_SQL);
}
export async function beginTransaction(c,readOnly){
 await c.query(readOnly?"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY":"BEGIN ISOLATION LEVEL REPEATABLE READ READ WRITE");
}
export async function confirmTransaction(c,readOnly){
 await c.query("SET LOCAL statement_timeout='15s'");
 await c.query("SET LOCAL lock_timeout='2s'");
 await c.query("SET LOCAL row_security=off");
 await c.query("SET LOCAL TIME ZONE 'UTC'");
 await c.query("SET LOCAL search_path=pg_catalog,public");
 const r=one(await c.query("SELECT current_setting('transaction_read_only') AS read_only,current_setting('transaction_isolation') AS isolation,current_setting('row_security') AS row_security"));
 if(r.read_only!==(readOnly?"on":"off")||r.isolation!=="repeatable read"||r.row_security!=="off")fail("NI22_TRANSACTION_MISMATCH");
}
const publicCodes=new Set(["NI22_INVALID_SCHEMA_RESULT","NI22_TRANSACTION_MISMATCH","NI22_MIGRATION_INVALID_ARGUMENT","NI22_BASELINE_INVALID","NI22_HISTORY_SCHEMA_CONFLICT","NI22_MIGRATION_PLAN_CHANGED","NI22_HISTORY_SCHEMA_INVALID","NI22_ROLLBACK_FAILED"]);
export async function migrateHistory(pool,{mode,expectedPlan}={}){
 if(!["preview","apply","verify"].includes(mode)||(mode==="apply"?!/^[0-9a-f]{64}$/.test(expectedPlan||""):expectedPlan!==undefined))fail("NI22_MIGRATION_INVALID_ARGUMENT");
 let c,begun=false,discard=false,stage="connect",connections=0,committed=false,uncertain=false;
 try{
  c=await pool.connect();connections=1;stage="begin";
  await beginTransaction(c,mode!=="apply");begun=true;
  stage="transaction";await confirmTransaction(c,mode!=="apply");
  stage="baseline";const p=one(await c.query(PREFLIGHT_SQL));
  if(p.firm_key_valid!==true||typeof p.firm_oid!=="string"||typeof p.signal_oid!=="string"||p.signal_oid===""||!(await checkIndex(c)))fail("NI22_BASELINE_INVALID");
  if([p.history_exists,p.history_index_exists,p.pk_name_exists].some(v=>typeof v!=="boolean"))fail("NI22_INVALID_SCHEMA_RESULT");
  const installed=p.history_exists;
  if(installed?!(p.history_index_exists&&p.pk_name_exists&&await checkHistorySchema(c)):p.history_index_exists||p.pk_name_exists)fail("NI22_HISTORY_SCHEMA_CONFLICT");
  const plan=createHash("sha256").update(JSON.stringify({build:BUILD,baseline:p,ddl:[CREATE_TABLE_SQL,CREATE_INDEX_SQL]})).digest("hex");
  if(mode==="apply"){
   if(installed||plan!==expectedPlan)fail("NI22_MIGRATION_PLAN_CHANGED");
   stage="create_table";await c.query(CREATE_TABLE_SQL);
   stage="create_index";await c.query(CREATE_INDEX_SQL);
   stage="verify_schema";if(!await checkHistorySchema(c))fail("NI22_HISTORY_SCHEMA_INVALID");
   stage="commit";try{await c.query("COMMIT");committed=true;begun=false;}catch{uncertain=true;throw Error("commit");}
   return {...base,ok:true,mode,status:"history_schema_committed",plan_sha256:plan,database_connections:connections,database_record_writes:0,schema_changes:2,history_table_installed:true};
  }
  if(mode==="verify"&&!installed)fail("NI22_HISTORY_SCHEMA_INVALID");
  stage="rollback";try{await c.query("ROLLBACK");begun=false;}catch{discard=true;fail("NI22_ROLLBACK_FAILED");}
  return {...base,ok:true,mode,status:mode==="verify"?"history_schema_verified_read_only":installed?"history_schema_already_installed":"history_schema_plan_ready",
   plan_sha256:plan,database_connections:connections,database_record_writes:0,schema_changes:0,history_table_installed:installed,
   apply_allowed:mode==="preview"&&!installed,read_only_transaction_confirmed:true};
 }catch(e){
  if(begun){try{await c.query("ROLLBACK");begun=false;}catch{discard=true;uncertain=mode==="apply";}}
  return {...base,ok:false,mode,status:"history_migration_stopped",stage,
   code:publicCodes.has(e?.code)?e.code:"NI22_MIGRATION_FAILED",database_connections:connections,database_record_writes:0,
   schema_changes:committed?2:uncertain?null:0,commit_outcome_uncertain:uncertain};
 }finally{if(c)c.release(discard);}
}
