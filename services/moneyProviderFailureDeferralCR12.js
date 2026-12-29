// CR.1.2: explicit, expiring operational deferral; not failure supersession or successful publication.
// Restricted to the observed held 2026 national vendor incident. No wildcard approvals or renewal.
import {createHash} from 'node:crypto';
export const PHASE='CR.1.2', BUILD='CR12-PROVIDER-FAILURE-DEFERRAL-1';
export const TARGET=Object.freeze({
 lane:'vendors',cycle:2026,scope_key:'national',
 scan_id:'aab0873b-1941-4410-91f0-9e78983178bd',
 status:'paused',last_error:'FEC_REQUEST_FAILED',
 pages:778,records:'77800',cutoff:'2026-12-09',
 updated_at:'2026-12-29T18:45:52.952Z',held_at:'2026-12-29T18:53:25.610Z',
 hold_reason:'National vendor backfill deferred after FEC HTTP 504; preserve existing checkpoint pending provider recovery'
});
export const MAX_DEFERRAL_MS=7*86400000;
export const TABLE='public.money_provider_failure_deferrals_cr12';
const SAFE=new Set(['CR12_INVALID_ARGUMENT','CR12_INVALID_EXPIRY','CR12_INCIDENT_CHANGED','CR12_STORAGE_INVALID','CR12_PLAN_MISMATCH','CR12_APPROVAL_ALREADY_EXISTS','CR12_IMPORT_LOCK_BUSY','CR12_TRANSACTION_UNVERIFIED','CR12_DB_RESULT_INVALID','CR12_COMMIT_UNCERTAIN','CR12_DB_FAILED','CR12_ROLLBACK_FAILED','CR12_STARTUP_FAILED']);
function fail(code){throw Object.assign(Error(code),{code});}
export function safeCode(e){return SAFE.has(e?.code)?e.code:'CR12_DB_FAILED';}
const hash=s=>createHash('sha256').update(s).digest('hex');
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const iso=v=>{
 if(v instanceof Date)return Number.isFinite(v.getTime())?v.toISOString():null;
 if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v))return null;
 const d=new Date(v);return Number.isFinite(d.getTime())&&d.toISOString()===v?v:null;
};
const validReason=s=>typeof s==='string'&&s.length>=12&&s.length<=500&&s===s.trim()&&!/[\u0000-\u001f\u007f]/.test(s);
const sameTarget=r=>r?.lane===TARGET.lane&&r?.cycle===TARGET.cycle&&r?.scope_key===TARGET.scope_key;
export const BASE=Object.freeze({phase:PHASE,build:BUILD,provider_requests:0,source_network_requests:0,signal_records_changed:0,import_records_changed:0,checkpoint_records_changed:0,hold_records_changed:0,publication_records_changed:0,automatic_resume:false,automatic_renewal:false,source_recovery_claimed:false,national_coverage_complete:false,deployments:0,authorization_to_deploy:false,checksum_is_authentication:false});
export function parseArgs(args){
 if(args.length===1&&args[0]==='--verify')return {mode:'verify'};
 const mode=args[0]==='--preview'?'preview':args[0]==='--apply'?'apply':null;
 if(!mode)fail('CR12_INVALID_ARGUMENT');
 const options={};
 for(const arg of args.slice(1)){
  const match=/^--(expires-at|reason|expect-plan)=(.+)$/.exec(arg);
  if(!match||Object.hasOwn(options,match[1]))fail('CR12_INVALID_ARGUMENT');
  options[match[1]]=match[2];
 }
 if(!iso(options['expires-at'])||!validReason(options.reason)||(mode==='apply'?!hex(options['expect-plan']):Object.hasOwn(options,'expect-plan')))fail('CR12_INVALID_ARGUMENT');
 return {mode,expiresAt:options['expires-at'],reason:options.reason,expected:options['expect-plan']};
}
function one(r){if(!Array.isArray(r?.rows)||r.rows.length!==1||!r.rows[0])fail('CR12_DB_RESULT_INVALID');return r.rows[0];}
const SNAPSHOT=`/* CR12 incident snapshot; exact scope, no raw payloads exposed */
SELECT c.lane,c.cycle,c.scope_key,c.active_scan_id::text AS scan_id,
 c.published_scan_id::text AS published_scan_id,c.published_at,c.needs_scores,
 s.lane AS scan_lane,s.cycle AS scan_cycle,s.scope_key AS scan_scope,
 s.status,s.pages,s.records::text AS records,s.last_error,s.updated_at,s.completed_at,s.cutoff::text,
 h.held_at,h.reason AS hold_reason,
 jsonb_build_object('checkpoint',to_jsonb(c),'scan',to_jsonb(s),'hold',to_jsonb(h))::text AS snapshot_text
 FROM public.money_import_checkpoints c JOIN public.money_import_scans s ON s.id=c.active_scan_id
 JOIN public.money_import_scope_holds h ON h.lane=c.lane AND h.cycle=c.cycle AND h.scope_key=c.scope_key
 WHERE c.lane=$1 AND c.cycle=$2 AND c.scope_key=$3`;
export function captureIncident(row){
 if(!sameTarget(row)||row.scan_id!==TARGET.scan_id||row.scan_lane!==TARGET.lane||row.scan_cycle!==TARGET.cycle||row.scan_scope!==TARGET.scope_key||
 row.status!==TARGET.status||row.last_error!==TARGET.last_error||row.pages!==TARGET.pages||row.records!==TARGET.records||
 row.cutoff!==TARGET.cutoff||iso(row.updated_at)!==TARGET.updated_at||iso(row.held_at)!==TARGET.held_at||row.hold_reason!==TARGET.hold_reason||
 row.published_scan_id!==null||row.published_at!==null||row.completed_at!==null||row.needs_scores!==false||
 typeof row.snapshot_text!=='string'||row.snapshot_text.length===0||Buffer.byteLength(row.snapshot_text)>65536)fail('CR12_INCIDENT_CHANGED');
 // Bind the full scan, checkpoint and hold JSONB representation, including exact DB timestamps/cursor.
 // Never emit the representation itself. SQL is run under UTC for deterministic timestamp conversion.
 return {...TARGET,evidence_sha256:hash(row.snapshot_text),published_scan_id:null,published_at:null,needs_scores:false};
}
export async function readIncident(client,{lock=false}={}){
 const r=await client.query(SNAPSHOT+(lock?' FOR UPDATE OF c,s,h':''),[TARGET.lane,TARGET.cycle,TARGET.scope_key]);
 if(!Array.isArray(r?.rows)||r.rows.length!==1)fail('CR12_INCIDENT_CHANGED');
 return captureIncident(r.rows[0]);
}
export const CREATE_SQL=`CREATE TABLE public.money_provider_failure_deferrals_cr12 (
 scan_id uuid PRIMARY KEY,
 evidence_sha256 text NOT NULL CHECK(evidence_sha256 ~ '^[a-f0-9]{64}$'),
 plan_sha256 text NOT NULL CHECK(plan_sha256 ~ '^[a-f0-9]{64}$'),
 approved_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL,
 reason text NOT NULL CHECK(length(reason) BETWEEN 12 AND 500),
 provider_status_reported integer NOT NULL CHECK(provider_status_reported=504),
 schema_created boolean NOT NULL,
 CHECK(expires_at>approved_at AND expires_at<=approved_at+interval '7 days')
)`;
const STORAGE_SQL=`/* CR12 storage shape */
SELECT c.relkind='r' AND c.relpersistence='p' AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity
 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal)
 AND (SELECT count(*) FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped)=8
 AND NOT EXISTS(
  SELECT 1 FROM (VALUES ('scan_id','uuid'),('evidence_sha256','text'),('plan_sha256','text'),
   ('approved_at','timestamp with time zone'),('expires_at','timestamp with time zone'),('reason','text'),
   ('provider_status_reported','integer'),('schema_created','boolean')) AS expected(name,typ)
  WHERE NOT EXISTS(SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
   AND a.attname=expected.name AND pg_catalog.format_type(a.atttypid,a.atttypmod)=expected.typ AND a.attnotnull))
 AND EXISTS(SELECT 1 FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid
    AND a.attname='scan_id' WHERE k.conrelid=c.oid AND k.contype='p' AND k.conkey=ARRAY[a.attnum])
 AS valid
FROM pg_catalog.pg_class c WHERE c.oid=to_regclass('public.money_provider_failure_deferrals_cr12')`;
export async function storageExists(client){
 const exists=one(await client.query("SELECT to_regclass('public.money_provider_failure_deferrals_cr12') AS relation"));
 if(exists.relation===null)return false;
 if(typeof exists.relation!=='string'||one(await client.query(STORAGE_SQL)).valid!==true)fail('CR12_STORAGE_INVALID');
 return true;
}
export async function readApproval(client){
 const r=await client.query(`SELECT scan_id::text,evidence_sha256,plan_sha256,approved_at,expires_at,reason,provider_status_reported,schema_created FROM ${TABLE} WHERE scan_id=$1`,[TARGET.scan_id]);
 if(!Array.isArray(r?.rows)||r.rows.length>1)fail('CR12_DB_RESULT_INVALID');
 return r.rows[0]??null;
}
export async function readClock(client){
 const now=iso(one(await client.query('SELECT clock_timestamp() AS now_utc')).now_utc);
 if(!now)fail('CR12_DB_RESULT_INVALID');return now;
}
function intent(incident,expiresAt,reason,schemaCreated){
 return {phase:PHASE,build:BUILD,scope:[TARGET.lane,TARGET.cycle,TARGET.scope_key],scan_id:TARGET.scan_id,evidence_sha256:incident.evidence_sha256,
 expires_at:expiresAt,reason,provider_status_reported:504,schema_creation_required:schemaCreated,disposition:'deferred_unresolved_provider_failure'};
}
export function planApproval(incident,args,now,schemaCreated){
 const until=iso(args.expiresAt),time=iso(now);
 if(!until||!time||Date.parse(until)<=Date.parse(time)||Date.parse(until)-Date.parse(time)>MAX_DEFERRAL_MS)fail('CR12_INVALID_EXPIRY');
 if(!validReason(args.reason)||!hex(incident?.evidence_sha256)||typeof schemaCreated!=='boolean')fail('CR12_INVALID_ARGUMENT');
 const proposal=intent(incident,until,args.reason,schemaCreated);
 return {proposal,plan_sha256:hash(JSON.stringify(proposal))};
}
export function evaluateApproval(incident,approval,now){
 if(!approval)return {status:'not_approved',active:false};
 const approved=iso(approval.approved_at),expires=iso(approval.expires_at),clock=iso(now);
 if(!approved||!expires||!clock||approval.scan_id!==TARGET.scan_id||!hex(approval.evidence_sha256)||!hex(approval.plan_sha256)||
 !validReason(approval.reason)||approval.provider_status_reported!==504||typeof approval.schema_created!=='boolean'||
 Date.parse(expires)<=Date.parse(approved)||Date.parse(expires)-Date.parse(approved)>MAX_DEFERRAL_MS||Date.parse(approved)>Date.parse(clock)||Date.parse(approved)<Date.parse(TARGET.held_at))
 return {status:'invalid_approval',active:false};
 if(approval.evidence_sha256!==incident.evidence_sha256)return {status:'incident_changed',active:false};
 if(hash(JSON.stringify(intent(incident,expires,approval.reason,approval.schema_created)))!==approval.plan_sha256)return {status:'invalid_approval',active:false};
 if(Date.parse(clock)>=Date.parse(expires))return {status:'expired',active:false,expires_at:expires};
 return {status:'active',active:true,approved_at:approved,expires_at:expires,reason:approval.reason,plan_sha256:approval.plan_sha256};
}
export async function checkHeldProviderDeferral(client,row){
 if(!sameTarget(row)||!row.held_at||row.last_error!==TARGET.last_error||row.status!==TARGET.status)return {status:'not_eligible',active:false};
 try{
  const tx=one(await client.query("SELECT current_setting('transaction_read_only') AS read_only,current_setting('transaction_isolation') AS isolation,current_setting('TimeZone') AS timezone"));
  if(tx.read_only!=='on'||tx.isolation!=='repeatable read'||tx.timezone!=='UTC')fail('CR12_TRANSACTION_UNVERIFIED');
  if(!await storageExists(client))return {status:'not_approved',active:false};
  const approval=await readApproval(client);
  if(!approval)return {status:'not_approved',active:false};
  const incident=await readIncident(client);
  return evaluateApproval(incident,approval,await readClock(client));
 }catch(e){
  // Expected state drift is not a successful check. Database or schema faults fail the whole monitor.
  if(e?.code==='CR12_INCIDENT_CHANGED')return {status:'incident_changed',active:false};
  throw e;
 }
}

async function setup(client,mode){
 const write=mode==='apply';
 await client.query(write?'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
}
async function verifyTx(client,write){
 for(const sql of ["SET LOCAL statement_timeout='15s'","SET LOCAL lock_timeout='5s'","SET LOCAL TIME ZONE 'UTC'","SET LOCAL search_path=pg_catalog,public","SET LOCAL row_security=off"])await client.query(sql);
 const tx=one(await client.query("SELECT current_setting('transaction_read_only') AS read_only,current_setting('transaction_isolation') AS isolation,current_setting('TimeZone') AS timezone,current_setting('row_security') AS row_security"));
 if(tx.read_only!==(write?'off':'on')||tx.isolation!==(write?'read committed':'repeatable read')||tx.timezone!=='UTC'||tx.row_security!=='off')fail('CR12_TRANSACTION_UNVERIFIED');
}
export async function manageDeferral(pool,args){
 if(!['preview','apply','verify'].includes(args?.mode))fail('CR12_INVALID_ARGUMENT');
 const write=args.mode==='apply';
 let c,started=false,discard=false,commitAttempted=false;
 try{
  c=await pool.connect();
  try{await setup(c,args.mode);started=true;}catch(e){discard=true;throw e;}
  await verifyTx(c,write);
  if(write){
   // Same advisory key as existing session-level importer lock; transaction lock auto releases.
   if(one(await c.query("SELECT pg_try_advisory_xact_lock(hashtextextended('voterspheres:fec-sync',0)) AS acquired")).acquired!==true)fail('CR12_IMPORT_LOCK_BUSY');
  }
  const incident=await readIncident(c,{lock:write});
  const exists=await storageExists(c),approval=exists?await readApproval(c):null;
  const now=await readClock(c);
  let report;
  if(args.mode==='verify'){
   const result=evaluateApproval(incident,approval,now);
   report={...BASE,ok:result.active,mode:'verify',status:result.active?'cr12_active_deferral_verified':'cr12_deferral_not_active',database_connections:1,read_only_transaction_confirmed:true,schema_changes:0,deferral_records_written:0,incident,deferral_status:result.status,deferral:result};
  }else{
   if(approval)fail('CR12_APPROVAL_ALREADY_EXISTS'); // Even expired authorization is never renewed by this build.
   const plan=planApproval(incident,args,now,!exists);
   if(args.mode==='preview'){
    report={...BASE,ok:true,mode:'preview',status:'cr12_deferral_plan_ready',database_connections:1,read_only_transaction_confirmed:true,schema_changes:0,deferral_records_written:0,apply_allowed:true,incident,...plan};
   }else{
    if(!hex(args.expected)||args.expected!==plan.plan_sha256)fail('CR12_PLAN_MISMATCH');
    if(!exists){await c.query(CREATE_SQL);if(!await storageExists(c))fail('CR12_STORAGE_INVALID');}
    // Use the exact DB clock again; no approval is inserted if the deadline has passed.
    const approvedAt=await readClock(c);
    const replan=planApproval(incident,args,approvedAt,!exists);
    if(replan.plan_sha256!==plan.plan_sha256)fail('CR12_PLAN_MISMATCH');
    const r=await c.query(`INSERT INTO ${TABLE}(scan_id,evidence_sha256,plan_sha256,approved_at,expires_at,reason,provider_status_reported,schema_created)
     VALUES($1,$2,$3,$4::timestamptz,$5::timestamptz,$6,504,$7) RETURNING scan_id::text`,
     [TARGET.scan_id,incident.evidence_sha256,plan.plan_sha256,approvedAt,args.expiresAt,args.reason,!exists]);
    if(one(r).scan_id!==TARGET.scan_id)fail('CR12_DB_RESULT_INVALID');
    const after=await readIncident(c,{lock:true});
    if(after.evidence_sha256!==incident.evidence_sha256)fail('CR12_INCIDENT_CHANGED');
    const result=evaluateApproval(after,await readApproval(c),await readClock(c));
    if(!result.active||result.plan_sha256!==plan.plan_sha256)fail('CR12_DB_RESULT_INVALID');
    report={...BASE,ok:true,mode:'apply',status:'cr12_deferral_committed',database_connections:1,schema_changes:exists?0:1,deferral_records_written:1,incident,plan_sha256:plan.plan_sha256,deferral:result};
   }
  }
  try{
   if(write){commitAttempted=true;await c.query('COMMIT');}else await c.query('ROLLBACK');
   started=false;
  }catch{discard=true;fail(write?'CR12_COMMIT_UNCERTAIN':'CR12_ROLLBACK_FAILED');}
  return report;
 }catch(e){fail(safeCode(e));}
 finally{
  if(started&&!commitAttempted)try{await c.query('ROLLBACK');}catch{discard=true;}
  if(c)c.release(discard);
 }
}
