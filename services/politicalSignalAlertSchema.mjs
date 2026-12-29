// NI.2.3 additive alert state only. No signal or ingestion-history mutation.
import { createHash } from "node:crypto";
import { checkIndex } from "./politicalSignalIntegrity.mjs";
import { checkHistorySchema,beginTransaction,confirmTransaction } from "./politicalSignalHistorySchema.mjs";
export const TABLE="public.political_signal_alerts_ni23";
export const PHASE="NI.2.3",BUILD="NI23-INTELLIGENCE-ALERT-MONITORING-1";
export const base=Object.freeze({phase:PHASE,build:BUILD,signal_records_changed:0,ingestion_records_changed:0,automatic_ingestion_performed:false,notifications_sent:0,deployments:0,authorization_to_deploy:false});
export const error=code=>Object.assign(Error(code),{code});
export const fail=code=>{throw error(code)};
export const COLUMNS=Object.freeze([
 ["firm_id","integer",true],["alert_key","text",true],["state","text",true],["severity","text",true],
 ["reason","text",true],["activation_count","integer",true],["first_detected_at","timestamp with time zone",true],
 ["last_observed_at","timestamp with time zone",true],["last_changed_at","timestamp with time zone",true]
]);
export const CONSTRAINTS=Object.freeze([
 ["ni23_alert_pk","p","PRIMARY KEY (firm_id, alert_key)"],
 ["ni23_alert_firm_fk","f","FOREIGN KEY (firm_id) REFERENCES public.firms(id) ON DELETE CASCADE"],
 ["ni23_alert_positive_firm","c","CHECK (firm_id > 0)"],
 ["ni23_alert_key_length","c","CHECK (length(alert_key) >= 1 AND length(alert_key) <= 100)"],
 ["ni23_alert_state","c","CHECK (state = 'active' OR state = 'resolved')"],
 ["ni23_alert_severity","c","CHECK (severity = 'warning' OR severity = 'critical')"],
 ["ni23_alert_reason_length","c","CHECK (length(reason) >= 1 AND length(reason) <= 80)"],
 ["ni23_alert_activation","c","CHECK (activation_count >= 1)"],
 ["ni23_alert_change_time","c","CHECK (last_changed_at >= first_detected_at)"],
 ["ni23_alert_observed_time","c","CHECK (last_observed_at >= last_changed_at)"]
]);
export const DDL=`CREATE TABLE ${TABLE} (
 firm_id integer NOT NULL, alert_key text NOT NULL, state text NOT NULL, severity text NOT NULL,
 reason text NOT NULL, activation_count integer NOT NULL, first_detected_at timestamptz NOT NULL,
 last_observed_at timestamptz NOT NULL, last_changed_at timestamptz NOT NULL,
 ${CONSTRAINTS.map(([name,,def])=>"CONSTRAINT "+name+" "+def).join(",\n ")}
)`;
const PREFLIGHT=`/* NI23 migration preflight */
SELECT current_database() AS db_name,current_user AS db_user,
 COALESCE(inet_server_addr()::text,'local_socket') AS server_address,COALESCE(inet_server_port(),0) AS server_port,
 to_regclass('public.firms')::oid::text AS firm_oid,to_regclass('public.political_signals')::oid::text AS signal_oid,
 to_regclass('public.political_signal_ingestion_runs_ni22')::oid::text AS history_oid,
 to_regclass('${TABLE}') IS NOT NULL AS alert_exists,
 to_regclass('public.ni23_alert_pk') IS NOT NULL AS pk_exists`;
const REL=`/* NI23 alert relation */
SELECT c.relkind='r' AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity AND NOT c.relhasrules
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal) AS valid
FROM pg_catalog.pg_class c WHERE c.oid=to_regclass('${TABLE}')`;
const COL=`/* NI23 alert columns */
SELECT a.attname AS name,format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull AS required,
 a.atthasdef OR a.attidentity<>'' OR a.attgenerated<>'' AS unexpected_default
FROM pg_catalog.pg_attribute a WHERE a.attrelid=to_regclass('${TABLE}') AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`;
const CON=`/* NI23 alert constraints */
SELECT conname AS name,contype AS type,convalidated AS validated,condeferrable AS deferrable,
 pg_get_constraintdef(oid,true) AS definition FROM pg_catalog.pg_constraint
WHERE conrelid=to_regclass('${TABLE}') AND contype IN ('p','f','c','u','x') ORDER BY conname`;
const PK=`/* NI23 alert primary index */
SELECT i.indisvalid AND i.indisready AND i.indislive AND i.indisunique AND i.indisprimary AND i.indimmediate
 AND i.indpred IS NULL AND i.indnkeyatts=2 AND i.indnatts=2 AS valid,
 pg_get_indexdef(i.indexrelid,1,true) AS first_key,pg_get_indexdef(i.indexrelid,2,true) AS second_key
FROM pg_catalog.pg_index i WHERE i.indrelid=to_regclass('${TABLE}') AND i.indexrelid=to_regclass('public.ni23_alert_pk')`;
export const one=r=>{if(!Array.isArray(r?.rows)||r.rows.length!==1||!r.rows[0])fail("NI23_INVALID_DB_RESULT");return r.rows[0];};
const norm=s=>typeof s==="string"?s.replace(/::text\b/g,"").replace(/public\./g,"").replace(/[\s()]/g,""):"";
export async function checkAlertSchema(db){
 const rel=(await db.query(REL)).rows;
 if(!Array.isArray(rel)||rel.length!==1||rel[0].valid!==true)return false;
 const cols=(await db.query(COL)).rows;
 if(!Array.isArray(cols)||cols.length!==COLUMNS.length||cols.some((r,i)=>r.name!==COLUMNS[i][0]||r.type!==COLUMNS[i][1]||r.required!==COLUMNS[i][2]||r.unexpected_default!==false))return false;
 const cons=(await db.query(CON)).rows;
 if(!Array.isArray(cons)||cons.length!==CONSTRAINTS.length)return false;
 const byName=new Map(cons.map(r=>[r.name,r]));
 if(byName.size!==CONSTRAINTS.length||CONSTRAINTS.some(([name,type,def])=>{const r=byName.get(name);return !r||r.type!==type||r.validated!==true||r.deferrable!==false||norm(r.definition)!==norm(def)}))return false;
 const ix=(await db.query(PK)).rows;
 return Array.isArray(ix)&&ix.length===1&&ix[0].valid===true&&ix[0].first_key==="firm_id"&&ix[0].second_key==="alert_key";
}
export const safeCode=e=>typeof e?.code==="string"&&/^NI23_(?:INVALID_ARGUMENT|INVALID_DB_RESULT|BASELINE_INVALID|SCHEMA_CONFLICT|SCHEMA_INVALID|PLAN_CHANGED|ROLLBACK_FAILED|LOCK_BUSY|TRANSACTION_MISMATCH|INVALID_OBSERVATION|INVALID_ALERT_STATE|CLOCK_INVALID|STALE_EVALUATION|DATABASE_CONFIG_REQUIRED|FIRM_REQUIRED|MONITOR_FAILED|MIGRATION_FAILED|POOL_CLOSE_FAILED)$/.test(e.code)?e.code:"NI23_MONITOR_FAILED";
export async function migrateAlerts(pool,{mode,expectedPlan}={}){
 if(!["preview","apply","verify"].includes(mode)||(mode==="apply"?!/^[0-9a-f]{64}$/.test(expectedPlan||""):expectedPlan!==undefined))fail("NI23_INVALID_ARGUMENT");
 let c,begun=false,discard=false,stage="connect",uncertain=false,connections=0;
 try{
  c=await pool.connect();connections=1;stage="begin";
  await beginTransaction(c,mode!=="apply");begun=true;
  stage="transaction";await confirmTransaction(c,mode!=="apply");
  stage="baseline";const p=one(await c.query(PREFLIGHT));
  if(![p.firm_oid,p.signal_oid,p.history_oid].every(v=>typeof v==="string"&&/^\d+$/.test(v))||!await checkIndex(c)||!await checkHistorySchema(c))fail("NI23_BASELINE_INVALID");
  if(typeof p.alert_exists!=="boolean"||typeof p.pk_exists!=="boolean")fail("NI23_INVALID_DB_RESULT");
  const installed=p.alert_exists;
  if(installed?!(p.pk_exists&&await checkAlertSchema(c)):p.pk_exists)fail("NI23_SCHEMA_CONFLICT");
  const plan=createHash("sha256").update(JSON.stringify({build:BUILD,baseline:p,ddl:DDL})).digest("hex");
  if(mode==="apply"){
   if(installed||plan!==expectedPlan)fail("NI23_PLAN_CHANGED");
   stage="create_table";await c.query(DDL);
   stage="verify_schema";if(!await checkAlertSchema(c))fail("NI23_SCHEMA_INVALID");
   stage="commit";try{await c.query("COMMIT");begun=false;}catch{uncertain=true;throw error("NI23_MIGRATION_FAILED")}
   return {...base,ok:true,mode,status:"alert_schema_committed",plan_sha256:plan,database_connections:connections,database_record_writes:0,schema_changes:1,alert_table_installed:true};
  }
  if(mode==="verify"&&!installed)fail("NI23_SCHEMA_INVALID");
  stage="rollback";try{await c.query("ROLLBACK");begun=false;}catch{discard=true;fail("NI23_ROLLBACK_FAILED")}
  return {...base,ok:true,mode,status:mode==="verify"?"alert_schema_verified_read_only":installed?"alert_schema_already_installed":"alert_schema_plan_ready",
   plan_sha256:plan,database_connections:connections,database_record_writes:0,schema_changes:0,alert_table_installed:installed,
   apply_allowed:mode==="preview"&&!installed,read_only_transaction_confirmed:true};
 }catch(e){
  if(begun){try{await c.query("ROLLBACK");begun=false;}catch{discard=true;uncertain=mode==="apply";}}
  return {...base,ok:false,mode,status:"alert_migration_stopped",stage,code:safeCode(e),database_connections:connections,database_record_writes:0,schema_changes:uncertain?null:0,commit_outcome_uncertain:uncertain};
 }finally{if(c)c.release(discard);}
}
