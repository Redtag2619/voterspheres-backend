import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import {scopeConfig} from './fecMoneyProtocol.js';
import {MoneyCheckpointStore} from './moneyCheckpointStore.js';
import {resumeMoneyLane} from './resumableMoneyEngine.js';
import {moneyRefreshIntervals} from './moneyStoragePolicy.js';
import {withMoneyImportLock} from './moneyImportIntegrity.js';
import {NATIONAL_VENDOR_POLICY,createNationalVendorRequest,fairVendorCycleOrder,fail} from './nationalVendorCollectionProtocol.js';
const root=new URL('../',import.meta.url);
const required={
 money_import_checkpoints:['lane','cycle','scope_key','committees','active_scan_id','published_scan_id','published_at'],
 money_import_scans:['id','lane','cycle','scope_key','config','status','cutoff','cursor','pages','records','anchor','publish_cursor','last_error','completed_at','updated_at'],
 money_import_records:['scan_id','record_id','digest','payload'],money_import_pages:['scan_id','ordinal','fingerprint','rows_received'],
 money_import_scope_holds:['lane','cycle','scope_key','held_at','reason'],resumable_money_storage_version:['version'],election_cycles:['cycle_year','is_selectable']};
export const NATIONAL_VENDOR_STORAGE_COLUMNS=required;
const dependencies=['services/fecMoneyProtocol.js','services/fecHttpClient.js','services/fecPeriodAvailability.js','services/moneyCheckpointStore.js','services/resumableMoneyEngine.js','services/moneyStoragePolicy.js','services/moneySnapshotProjection.js','services/moneyImportIntegrity.js','services/nationalVendorCollection.js','services/nationalVendorCollectionProtocol.js'];
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}':JSON.stringify(value);
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
export async function collectionSourceFingerprints(){
 const out={};for(const name of dependencies){const raw=await fs.readFile(new URL(name,root),'utf8');out[name]=hash(raw.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').replace(/\n+$/,''));}return out;
}
export async function nationalVendorPreflight(client,config,fingerprints){
 await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 try{
  await client.query("SET LOCAL statement_timeout='30s'");await client.query("SET LOCAL lock_timeout='3s'");
  const columns=(await client.query(`SELECT table_name,column_name,data_type,column_default,is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name=ANY($1::text[]) ORDER BY table_name,column_name`,[Object.keys(required)])).rows;
  const missing=[];for(const [table,fields]of Object.entries(required))for(const field of fields)if(!columns.some(r=>r.table_name===table&&r.column_name===field))missing.push(table+'.'+field);
  for(const [table,field]of [['money_import_records','payload'],['money_import_scans','cursor'],['money_import_scans','config'],['money_import_checkpoints','committees']]){const column=columns.find(r=>r.table_name===table&&r.column_name===field);if(column&&column.data_type!=='jsonb')missing.push(table+'.'+field+': expected jsonb');}
  if(missing.length)return {ok:false,code:'NATIONAL_VENDOR_STORAGE_INCOMPATIBLE',missing,policy:NATIONAL_VENDOR_POLICY};
  const versions=(await client.query('SELECT version FROM public.resumable_money_storage_version ORDER BY version')).rows.map(r=>Number(r.version));
  if(versions.length!==1||versions[0]!==1)return {ok:false,code:'NATIONAL_VENDOR_STORAGE_VERSION_MISMATCH',versions,policy:NATIONAL_VENDOR_POLICY};
  const registered=(await client.query('SELECT cycle_year FROM public.election_cycles WHERE is_selectable=TRUE AND cycle_year=ANY($1::int[]) ORDER BY cycle_year',[config.cycles])).rows.map(r=>Number(r.cycle_year));
  if(config.cycles.some(c=>!registered.includes(c)))return {ok:false,code:'NATIONAL_VENDOR_CYCLE_NOT_SELECTABLE',registered,policy:NATIONAL_VENDOR_POLICY};
  const holds=(await client.query("SELECT cycle,scope_key,held_at,reason FROM public.money_import_scope_holds WHERE lane='vendors' AND cycle=ANY($1::int[]) ORDER BY cycle,scope_key",[config.cycles])).rows;
  const states=(await client.query(`SELECT c.cycle,c.scope_key,c.active_scan_id::text,c.published_scan_id::text,
 s.status AS active_status,s.pages,s.records,s.last_error,s.updated_at AS last_progress
 FROM public.money_import_checkpoints c LEFT JOIN public.money_import_scans s ON s.id=c.active_scan_id
 WHERE c.lane='vendors' AND c.scope_key='national' AND c.cycle=ANY($1::int[]) ORDER BY c.cycle`,[config.cycles])).rows;
  const storage=(await client.query(`SELECT c.relname AS table_name,pg_total_relation_size(c.oid)::text AS total_bytes
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY($1::text[]) ORDER BY c.relname`,[['money_import_records','money_import_scans','money_import_pages']])).rows;
  const db=(await client.query('SELECT current_database() AS database_name')).rows[0]?.database_name;if(!db)throw fail('DATABASE_IDENTITY_UNAVAILABLE');
  const planConfig={cycles:config.cycles,requests:config.requests,pages:config.pages,lane:'vendors',scope:'national',per_page:100,archive_only:true};
  const plan=hash(canonical({protocol:1,config:planConfig,columns,versions,registered,fingerprints,database_identity_hash:hash(db)}));
  return {ok:true,mode:'national_vendor_collection_preflight',plan,config:planConfig,national_states:states,vendor_holds:holds,storage_sizes:storage,
   source_fingerprints:fingerprints,publication_mode:'Archive only. National snapshot publication is disabled; existing published pointers remain unchanged.',
   coverage_note:'National includes all Schedule B payees, not only direct-mail firms. No committee, name, amount or three-date filter is applied. A held committee scope blocks the overlapping national cycle.',policy:NATIONAL_VENDOR_POLICY};
 }finally{await client.query('ROLLBACK');}
}
export async function collectNationalVendorCycles({client,config,apiKey,requestBudget,store,engine=resumeMoneyLane,refreshIntervals=moneyRefreshIntervals(),onProgress=()=>{}}){
 const holds=(await client.query("SELECT cycle,scope_key,held_at,reason FROM public.money_import_scope_holds WHERE lane='vendors' AND cycle=ANY($1::int[])",[config.cycles])).rows;
 const times=(await client.query("SELECT cycle,MAX(updated_at) AS last_progress FROM public.money_import_scans WHERE lane='vendors' AND scope_key='national' AND cycle=ANY($1::int[]) GROUP BY cycle",[config.cycles])).rows;
 const order=fairVendorCycleOrder(config.cycles,times),results=[],errors=[];
 // Instance-local overrides: original store implementation and all other workers remain unchanged.
 const adapter=Object.create(store);
 adapter.fail=async(c,s,code)=>{if(code!=='VENDOR_REQUEST_BUDGET_EXHAUSTED')await store.fail(c,s,code);};
 adapter.publishChunk=async(_c,state)=>state;
 let exhausted=false;
 for(const cycle of order){
  const blocking=holds.filter(h=>Number(h.cycle)===cycle);
  if(blocking.length){results.push({cycle,status:'held_due_to_overlapping_vendor_scope',holds:blocking});continue;}
  const scope=scopeConfig({lane:'vendors',cycle,national:true,committees:[],perPage:100});
  if(requestBudget.remaining()<=0){exhausted=true;results.push({cycle,status:'deferred_request_budget'});continue;}
  const before=await store.load(scope);let state;
  try{
   if(before?.status==='publishing')state=before;
   else state=await engine({store:adapter,request:requestBudget.request,apiKey,config:scope,pageBudget:config.pages,publishBudget:1,refreshIntervals});
   const result={cycle,status:state.status==='publishing'?'archive_complete_awaiting_publication':state.status,scan_id:state.id,pages:Number(state.pages||0),staged_records:Number(state.records||0),pages_committed_this_run:Math.max(0,Number(state.pages||0)-(state.id===before?.id?Number(before.pages||0):0)),published:false,
    ...(state.nextDueAt?{next_due_at:state.nextDueAt}:{}),...(state.underlyingStatus?{underlying_status:state.underlyingStatus}:{})};
   results.push(result);onProgress(result);
  }catch(error){
   if(error.code==='VENDOR_REQUEST_BUDGET_EXHAUSTED'){exhausted=true;results.push({cycle,status:'paused_request_budget',published:false});continue;}
   // Exhausting the request budget during a real provider failure is still an error.
   // Only a page that was never requested is a neutral work-budget pause.
   if(requestBudget.remaining()<=0)exhausted=true;
   errors.push({cycle,code:/^[A-Z_0-9]{2,96}$/.test(error.code||'')?error.code:'VENDOR_COLLECTION_FAILED',
    provider_status:Number.isInteger(error.providerStatus)&&error.providerStatus>=100&&error.providerStatus<=599?error.providerStatus:null,
    ...(Number.isInteger(error.attempts)&&error.attempts>=1&&error.attempts<=4?{attempts:error.attempts}:{}),
    ...(error.retryStopReason==='request_budget'?{retry_stop_reason:'request_budget'}:{})});
   // Provider/network/storage failures stop this run rather than multiplying requests across cycles.
   break;
  }
 }
 return {ok:!errors.length,mode:'national_vendor_archive_collection',cycles_requested:config.cycles,cycle_order:order,provider_requests:requestBudget.used(),request_budget:config.requests,budget_exhausted:exhausted,results,errors,publication_changes:0,
  note:'A finished archive has reached an empty terminal page, but is not published to vendor dashboards. No nationwide completeness or reconciled spending claim is made.',policy:NATIONAL_VENDOR_POLICY};
}
export async function runNationalVendorCollection(pool,config,{onProgress=()=>{}}={}){
 const apiKey=(process.env.FEC_API_KEY||process.env.OPENFEC_API_KEY||'').trim();if(!apiKey)throw fail('FEC_KEY_MISSING');
 const fingerprints=await collectionSourceFingerprints();
 return withMoneyImportLock(pool,async client=>{
  const preflight=await nationalVendorPreflight(client,config,fingerprints);
  if(!preflight.ok)throw fail(preflight.code);
  if(preflight.plan!==config.plan)throw fail('NATIONAL_VENDOR_PLAN_CHANGED');
  const requestBudget=createNationalVendorRequest({requests:config.requests});
  return collectNationalVendorCycles({client,config,apiKey,requestBudget,store:new MoneyCheckpointStore(client),onProgress});
 });
}
