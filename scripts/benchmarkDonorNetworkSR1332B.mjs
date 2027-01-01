// Read-only production gate. No DDL, provider calls, raw output, or auto retry.
import {pathToFileURL} from "node:url";
import {resolve} from "node:path";
import {performance} from "node:perf_hooks";
import {PAGE_FIELDS,OPTIMIZED_SQL,REFERENCE_SQL,parseDonorNetworkQuery,partitionDonorRows} from "../services/donorNetworkReadSR1332B.mjs";
import {readMoneyImportCoverage} from "../services/moneyImportCoverage.js";
const fail=code=>Object.assign(Error(code),{code});
const base={phase:"SR.1.3.3.2B",release_revision:"R2",build:"SR1332B-DONOR-NETWORK-PERFORMANCE-1",database_writes:0,schema_changes:0,provider_requests:0,deployments:0,authorization_to_deploy:false,raw_records_logged:0,optimized_statement_timeout_ms:5000,reference_audit_only_timeout_ms:15000};
const STATES=new Set("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY ALL".split(" "));
export function parseAuditArgs(args){
 if(args.length===1&&args[0]==="--preview")return {mode:"preview"};
 if(args[0]!=="--audit")throw fail("SR1332B_INVALID_ARGUMENT");
 const values={limit:"250"},seen=new Set();
 for(const arg of args.slice(1)){
  const m=/^--(cycle|state|limit|search|candidate-id)=(.+)$/.exec(arg);
  if(!m||seen.has(m[1]))throw fail("SR1332B_INVALID_ARGUMENT");
  seen.add(m[1]);values[m[1]]=m[2];
 }
 if(!seen.has("cycle")||!seen.has("state")||!STATES.has(values.state)||!/^\d{4}$/.test(values.cycle)||
    !/^\d+$/.test(values.limit)||Number(values.limit)<1||Number(values.limit)>500)throw fail("SR1332B_INVALID_SCOPE");
 const scope=parseDonorNetworkQuery({cycle:values.cycle,state:values.state==="ALL"?"":values.state,limit:values.limit,search:values.search||"",candidate_id:values["candidate-id"]||""});
 return {mode:"audit",scope};
}
const tableFields={
 donors:[...PAGE_FIELDS,"cycle","updated_at"],
 donors_read:[...PAGE_FIELDS,"cycle","updated_at"],
 money_donor_snapshots:["row_id","scan_id","committee_id","payload","amount","contributions"],
 money_import_scans:["id","lane","cycle","cutoff","status","pages","records","last_error","updated_at"],
 money_import_checkpoints:["lane","cycle","scope_key","committees","published_scan_id","active_scan_id","published_at","needs_scores"]
};
const exact={
 donors:{cycle:"integer",amount:"numeric",state:"text",donor_name:"text",donor_type:"text",candidate_name:"text",committee_name:"text",occupation:"text",employer:"text",city:"text",postal_code:"text",candidate_id:"text",committee_id:"text",source:"text"},
 money_donor_snapshots:{row_id:"integer",scan_id:"uuid",committee_id:"text",payload:"jsonb",amount:"numeric",contributions:"integer"},
 money_import_scans:{id:"uuid",cycle:"integer"},
 money_import_checkpoints:{lane:"text",cycle:"integer",scope_key:"text",committees:"jsonb",published_scan_id:"uuid",published_at:"timestamp with time zone"}
};
const canonicalFunction=`SELECT c.published_scan_id FROM money_import_checkpoints c JOIN money_import_scans s ON s.id=c.published_scan_id
 WHERE c.lane=request_lane AND c.cycle=request_cycle AND c.published_scan_id IS NOT NULL
 AND (c.scope_key='national' OR c.committees ? request_committee)
 ORDER BY s.cutoff DESC,c.published_at DESC,c.scope_key LIMIT 1`;
const normalize=s=>String(s).trim().replace(/;$/,"").replace(/\s+/g," ");
const CATALOG_SQL=`SELECT c.relname,a.attname,pg_catalog.format_type(a.atttypid,a.atttypmod) AS format_type,
 c.relkind,pg_catalog.pg_table_is_visible(c.oid) AS visible,pg_catalog.has_table_privilege(c.oid,'SELECT') AS readable
 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
 WHERE n.nspname='public' AND c.relname=ANY($1::text[])`;
const UNIQUE_SQL=`SELECT EXISTS (
 SELECT 1 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid=i.indrelid
 JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attname=$2
 WHERE n.nspname='public' AND c.relname=$1 AND i.indisunique AND i.indisvalid AND i.indisready AND i.indislive
 AND i.indnkeyatts=1 AND i.indkey[0]=a.attnum AND i.indpred IS NULL AND i.indexprs IS NULL
 ) AS verified`;
const FUNCTION_SQL=`SELECT p.prosrc,p.provolatile,p.prosecdef,p.proconfig,l.lanname,
 p.prorettype='uuid'::regtype AS returns_uuid
 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid=p.prolang
 WHERE p.oid=pg_catalog.to_regprocedure('public.money_published_scan(text,integer,text)')`;
export async function verifyDonorSchema(client) {
 const {rows}=await client.query(CATALOG_SQL,[Object.keys(tableFields)]);
 const problems=[];
 for(const [table,fields] of Object.entries(tableFields)){
  const relrows=rows.filter(r=>r.relname===table);
  for(const f of fields){
   const rowsForField=relrows.filter(r=>r.attname===f);
   if(rowsForField.length!==1||!rowsForField[0].visible||!rowsForField[0].readable||
    !(table==="donors_read"?rowsForField[0].relkind==="v":["r","p"].includes(rowsForField[0].relkind)))problems.push(table+"."+f);
  }
  for(const [f,type] of Object.entries(exact[table]||{})){
   if(relrows.find(r=>r.attname===f)?.format_type!==type)problems.push(table+"."+f+":type");
  }
 }
 for(const f of tableFields.donors_read){
  if(rows.find(r=>r.relname==="donors_read"&&r.attname===f)?.format_type!==rows.find(r=>r.relname==="donors"&&r.attname===f)?.format_type)problems.push("donors_read."+f+":type");
 }
 if(!["integer","bigint"].includes(rows.find(r=>r.relname==="donors"&&r.attname==="id")?.format_type))problems.push("donors.id:type");
 for(const [table,key] of [["donors","id"],["money_donor_snapshots","row_id"],["money_import_scans","id"]]){
  if((await client.query(UNIQUE_SQL,[table,key])).rows?.[0]?.verified!==true)problems.push(table+"."+key+":unique_index");
 }
 const fn=(await client.query(FUNCTION_SQL)).rows;
 const winnerVerified=fn.length===1&&normalize(fn[0].prosrc)===normalize(canonicalFunction)&&fn[0].provolatile==="s"&&fn[0].prosecdef===false&&fn[0].proconfig===null&&fn[0].lanname==="sql"&&fn[0].returns_uuid===true;
 if(!winnerVerified)problems.push("money_published_scan:definition");
 return {ready:problems.length===0,problems,winner_definition_verified:winnerVerified};
}
export function compareParity(optimized,reference){
 const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 return {page:equal(optimized.results,reference.results),summary:equal(optimized.summary,reference.summary),
  state_breakdown:equal(optimized.stateBreakdown,reference.stateBreakdown),committee_breakdown:equal(optimized.committeeBreakdown,reference.committeeBreakdown)};
}
export async function auditOnClient(client,scope,{clock=()=>performance.now()}={}){
 let stage="begin",started=false,readonly=false,schema,optimizedMs,referenceMs,optimized,reference,parity;
 const common={scope:{cycle:scope.cycle,state:scope.state||"ALL",limit:scope.limit,search_applied:!!scope.search,candidate_filter_applied:!!scope.candidate}};
 try{
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");started=true;
  await client.query("SET LOCAL statement_timeout = '5s'");
  await client.query("SET LOCAL lock_timeout = '1s'");
  await client.query("SET LOCAL idle_in_transaction_session_timeout = '10s'");
  stage="verify_read_only";
  if((await client.query("SHOW transaction_read_only")).rows?.[0]?.transaction_read_only!=="on")throw fail("SR1332B_READ_ONLY_NOT_VERIFIED");
  readonly=true;
  stage="schema";schema=await verifyDonorSchema(client);
  if(!schema.ready)return {...common,ok:false,status:"schema_review_required",read_only_transaction_confirmed:readonly,schema};
  stage="optimized";
  let t=clock();optimized=partitionDonorRows((await client.query(OPTIMIZED_SQL,scope.params)).rows,scope.limit);optimizedMs=Math.round(clock()-t);
  stage="reference";
  // Only the independent reference audit has the longer one-off cap, not the API.
  await client.query("SET LOCAL statement_timeout = '15s'");
  t=clock();reference=partitionDonorRows((await client.query(REFERENCE_SQL,scope.params)).rows,scope.limit);referenceMs=Math.round(clock()-t);
  stage="coverage";await client.query("SET LOCAL statement_timeout = '5s'");
  const coverage=await readMoneyImportCoverage(client,"donors",scope.cycle);
  if(coverage.cycle!==scope.cycle||coverage.lane!=="donors"||!Array.isArray(coverage.scopes))throw fail("SR1332B_INVALID_COVERAGE");
  parity=compareParity(optimized,reference);
  const matched=Object.values(parity).every(Boolean);
  // Actual timing is single sample including DB round trip; no percentile claim.
  return {...common,ok:matched,status:matched?"parity_verified":"parity_failed",read_only_transaction_confirmed:readonly,schema,
    optimized_elapsed_ms:optimizedMs,reference_elapsed_ms:referenceMs,optimized_faster:optimizedMs<referenceMs,
    parity,counts:{returned:optimized.results.length,total:optimized.summary.total_donors,state_groups:optimized.stateBreakdown.length,committee_groups:optimized.committeeBreakdown.length,coverage_scopes:coverage.scopes.length}};
 }catch(e){
  return {...common,ok:false,status:"audit_stopped",stage,code:e.code==="57014"?"STATEMENT_TIMEOUT":e.code==="55P03"?"LOCK_TIMEOUT":/^SR1332B_[A-Z_]+$/.test(e.code||"")?e.code:"SR1332B_QUERY_FAILED",read_only_transaction_confirmed:readonly,schema,optimized_elapsed_ms:optimizedMs,reference_elapsed_ms:referenceMs};
 }finally{
  if(started)try{await client.query("ROLLBACK");}catch{throw fail("SR1332B_ROLLBACK_FAILED");}
 }
}
async function main(args){
 let opts,client,connected=false,report,exit=1;
 try{
  opts=parseAuditArgs(args);
  if(opts.mode==="preview"){report={...base,ok:true,status:"audit_plan_ready",database_connections:0};exit=0;}
  else{
   process.env.DOTENV_CONFIG_QUIET="true";
   const {default:dotenv}=await import("dotenv");dotenv.config({quiet:true});
   if(!process.env.DATABASE_URL)throw fail("SR1332B_DATABASE_CONFIG_REQUIRED");
   const {default:pg}=await import("pg");
   const render=process.env.RENDER==="true"||process.env.NODE_ENV==="production"||process.env.DATABASE_URL.includes("render.com");
   client=new pg.Client({connectionString:process.env.DATABASE_URL,ssl:render?{rejectUnauthorized:false}:false,connectionTimeoutMillis:5000,query_timeout:18000,application_name:"sr1332b_read_only_parity"});
   client.on("error",()=>{});await client.connect();connected=true;
   const result=await auditOnClient(client,opts.scope);
   report={...base,...result,database_connections:1};exit=result.ok?0:1;
  }
 }catch(e){report={...base,ok:false,status:"audit_stopped",code:/^SR1332B_[A-Z_]+$/.test(e.code||"")?e.code:"SR1332B_AUDIT_FAILED",database_connections:connected?1:0};}
 finally{if(client)try{await client.end();}catch{report={...base,ok:false,status:"audit_stopped",code:"SR1332B_CONNECTION_CLOSE_FAILED",database_connections:connected?1:0};exit=1;}}
 console.log(JSON.stringify(report,null,2));process.exitCode=exit;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await main(process.argv.slice(2));
