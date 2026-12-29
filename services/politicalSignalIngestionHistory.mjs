// Durable start receipt + single terminal update. Unknown completion remains unknown.
// Only sanitized, bounded outcome fields are stored; no headlines, URLs, raw errors,
// candidates, tokens, actor IDs or source bodies are persisted in the ledger.
import { randomUUID } from "node:crypto";
import { positiveFirmId, assertFirmExists, boundedLimit } from "./politicalSignalIntegrity.mjs";
import { DEFAULT_FEEDS, selectedFeeds } from "./politicalSignalNewsCore.mjs";
import { FEED_IDS } from "./politicalSignalReliability.mjs";
import { checkHistorySchema,TABLE,beginTransaction,confirmTransaction,base } from "./politicalSignalHistorySchema.mjs";
const FEC_ID="fec_candidate_records";
const counts=["scanned","inserted","skipped","withheld","failed"];
const successfulNews=new Set(["completed","no_source_items"]);
const failedNews=new Set(["source_failed","write_failed"]);
const sourceFailureCodes=new Set(["rate_limited","http_failed","timeout","request_failed","rss_rejected"]);
function failureFields(f){
 const status=f.http_status,code=f.failure_code;
 if(status!==null&&(!Number.isInteger(status)||status<100||status>599))fail("NI22_INVALID_OUTCOME");
 if(f.status==="source_failed"){
  if(!sourceFailureCodes.has(code)||code==="rate_limited"&&status!==429||code==="http_failed"&&(status===null||status===429)||["timeout","request_failed"].includes(code)&&status!==null)fail("NI22_INVALID_OUTCOME");
 }else if(f.status==="write_failed"?code!=="signal_write_failed":code!==null)fail("NI22_INVALID_OUTCOME");
 if(f.status===notAttempted&&status!==null)fail("NI22_INVALID_OUTCOME");
 return {failure_code:code,http_status:status};
}
const notAttempted="not_attempted_after_write_failure";
const successfulRuns=new Set(["import_complete","no_new_records","no_source_items","no_source_rows"]);
const error=code=>Object.assign(Error(code),{code,statusCode:503});
const fail=code=>{throw error(code)};
const boundedCount=(v,max)=>{if(!Number.isSafeInteger(v)||v<0||v>max)fail("NI22_INVALID_OUTCOME");return v;};
const iso=v=>{
 const d=v instanceof Date?v:typeof v==="string"?new Date(v):null;
 if(!d||!Number.isFinite(d.getTime()))fail("NI22_INVALID_OUTCOME");return d.toISOString();
};
const strictTime=v=>{if(typeof v!=="string"||!/^(?:\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)$/.test(v)||iso(v)!==v)fail("NI22_INVALID_OUTCOME");return v;};
const sum=(a,k)=>a.reduce((n,r)=>n+r[k],0);
function countObject(r,max){const out=Object.fromEntries(counts.map(k=>[k,boundedCount(r?.[k],max)]));if(out.scanned!==out.inserted+out.skipped+out.withheld+out.failed)fail("NI22_INVALID_OUTCOME");return out;}
function idsFor(feeds){if(DEFAULT_FEEDS.length!==FEED_IDS.length)fail("NI22_FEED_CONFIG_MISMATCH");return feeds.map(f=>FEED_IDS[DEFAULT_FEEDS.indexOf(f)]);}
const timestampPair=r=>{
 if(r.status===notAttempted){if(r.started_at!==null||r.finished_at!==null)fail("NI22_INVALID_OUTCOME");return {started_at:null,finished_at:null};}
 const start=strictTime(r.started_at),end=strictTime(r.finished_at);
 if(end<start)fail("NI22_INVALID_OUTCOME");return {started_at:start,finished_at:end};
};
export function normalizeRequest(kind,input={}){
 const firmId=positiveFirmId(input.firmId);
 if(kind==="news"){
  const feeds=selectedFeeds(input.feeds),limit=boundedLimit(input.limitPerFeed,25,100);
  return {kind,firmId,limit,feedIds:idsFor(feeds),importArgs:{firmId,feeds,limitPerFeed:limit}};
 }
 if(kind==="fec"){
  const limit=boundedLimit(input.limit,500,1000);
  return {kind,firmId,limit,feedIds:[],importArgs:{firmId,limit}};
 }
 fail("NI22_INVALID_KIND");
}
export function sanitizeOutcome(r,request){
 if(!r||r.firm_id!==request.firmId||typeof r.ok!=="boolean")fail("NI22_INVALID_OUTCOME");
 const {kind,limit,feedIds}=request;
 const totals=countObject(r,limit*(kind==="news"?feedIds.length:1));
 if(kind==="news"){
  if(!Array.isArray(r.feed_results)||r.feed_results.length!==feedIds.length||r.feeds_requested!==feedIds.length)fail("NI22_INVALID_OUTCOME");
  let halted=false;
  const feeds=r.feed_results.map((f,i)=>{
   const id=idsFor([f.feed])[0];
   if(id!==feedIds[i]||!successfulNews.has(f.status)&&!failedNews.has(f.status)&&f.status!==notAttempted)fail("NI22_INVALID_OUTCOME");
   if(halted!==(f.status===notAttempted))fail("NI22_INVALID_OUTCOME");
   const c=countObject(f,limit);
   if(f.status==="write_failed"){if(c.failed!==1)fail("NI22_INVALID_OUTCOME");halted=true;}
   else if(c.failed!==0)fail("NI22_INVALID_OUTCOME");
   if(["source_failed","no_source_items",notAttempted].includes(f.status)&&c.scanned!==0||f.status==="completed"&&c.scanned<1)fail("NI22_INVALID_OUTCOME");
   return {feed_id:id,status:f.status,...timestampPair(f),...failureFields(f),...c};
  });
  const complete=feeds.filter(f=>successfulNews.has(f.status)).length,failed=feeds.filter(f=>failedNews.has(f.status)).length,not=feeds.filter(f=>f.status===notAttempted).length;
  const expected=complete!==feeds.length?(complete||totals.inserted||totals.skipped?"partial_failure":"source_or_write_failed"):totals.inserted?"import_complete":totals.scanned?"no_new_records":"no_source_items";
  if(counts.some(k=>sum(feeds,k)!==totals[k])||r.feeds_completed!==complete||r.feeds_failed!==failed||r.feeds_not_attempted!==not||r.ok!==(complete===feeds.length)||r.status!==expected)fail("NI22_INVALID_OUTCOME");
  return {status:expected,ok:r.ok,counts:totals,feeds,source_rows:null,unprocessed:null,progress_confirmed:true};
 }
 if(kind!=="fec"||feedIds.length)fail("NI22_INVALID_OUTCOME");
 if(r.status==="source_unavailable"){
  if(r.ok||totals.scanned!==0)fail("NI22_INVALID_OUTCOME");
  return {status:r.status,ok:false,counts:totals,feeds:[],source_rows:null,unprocessed:null,progress_confirmed:true};
 }
 const source_rows=boundedCount(r.source_rows,limit),unprocessed=boundedCount(r.unprocessed,limit);
 if(source_rows!==totals.scanned+unprocessed||totals.failed>1||!totals.failed&&unprocessed!==0)fail("NI22_INVALID_OUTCOME");
 const expected=totals.failed?(totals.inserted||totals.skipped?"partial_failure":"write_failed"):source_rows===0?"no_source_rows":totals.inserted?"import_complete":"no_new_records";
 if(r.ok!==(totals.failed===0)||r.status!==expected)fail("NI22_INVALID_OUTCOME");
 return {status:expected,ok:r.ok,counts:totals,feeds:[],source_rows,unprocessed,progress_confirmed:true};
}
const UNKNOWN=Object.freeze({status:"execution_unconfirmed",ok:false,counts:null,feeds:[],source_rows:null,unprocessed:null,progress_confirmed:false});
const START_SQL=`/* NI22 durable run start */
 INSERT INTO ${TABLE}(firm_id,run_id,kind,started_at,requested_limit,requested_feeds)
 VALUES($1,$2::uuid,$3,clock_timestamp(),$4,$5::jsonb) RETURNING run_id::text AS run_id`;
const FINISH_SQL=`/* NI22 terminal receipt */
 UPDATE ${TABLE} SET completed_at=clock_timestamp(),outcome=$3::jsonb
 WHERE firm_id=$1 AND run_id=$2::uuid AND completed_at IS NULL AND outcome IS NULL
 RETURNING run_id::text AS run_id`;
function receipt(result,runId){return Array.isArray(result?.rows)&&result.rows.length===1&&result.rows[0].run_id===runId;}
export function createTrackedImporter(db,kind,importer){
 if(!["news","fec"].includes(kind)||typeof importer!=="function")fail("NI22_INVALID_KIND");
 return async function tracked(input){
  const request=normalizeRequest(kind,input);
  await assertFirmExists(db,request.firmId); // invalid scope and caller inputs never create history
  const runId=randomUUID(), source=kind==="news"?"News Narrative":"FEC";
  const stopped=(status,extra={})=>({ok:false,status,source,firm_id:request.firmId,history_status:"unconfirmed",automatic_retry_safe:false,...extra});
  try{
   if(!await checkHistorySchema(db))return stopped("history_unavailable",{ingestion_attempted:false});
   const start=await db.query(START_SQL,[request.firmId,runId,kind,request.limit,JSON.stringify(request.feedIds)]);
   if(!receipt(start,runId))return stopped("history_unavailable",{ingestion_attempted:false});
  }catch{return stopped("history_unavailable",{ingestion_attempted:false});}
  let result,outcome;
  try{result=await importer(request.importArgs);outcome=sanitizeOutcome(result,request);}
  catch{
   // The importer may have committed some signals before throwing. Never invent zero progress.
   try{
    if(!receipt(await db.query(FINISH_SQL,[request.firmId,runId,JSON.stringify(UNKNOWN)]),runId))return stopped("ingestion_outcome_unconfirmed",{ingestion_attempted:true});
    return stopped("ingestion_outcome_unconfirmed",{history_status:"recorded",ingestion_attempted:true});
   }catch{return stopped("ingestion_outcome_unconfirmed",{ingestion_attempted:true});}
  }
  try{
   if(!receipt(await db.query(FINISH_SQL,[request.firmId,runId,JSON.stringify(outcome)]),runId))throw error("NI22_HISTORY_FINISH_FAILED");
   return {...result,history_status:"recorded",ingestion_attempted:true};
  }catch{
   // Actual importer outcome is known; persistence could have succeeded before an error.
   // Never launch another import automatically to compensate.
   return {...result,ok:false,status:"history_record_failed",ingestion_status:outcome.status,
    ingestion_ok:outcome.ok,history_status:"unconfirmed",ingestion_attempted:true,automatic_retry_safe:false};
  }
 };
}
export const HISTORY_LIMIT=100;
const HISTORY_SQL=`/* NI22 scoped run history */
 SELECT kind,started_at,completed_at,requested_limit,requested_feeds,outcome
 FROM ${TABLE} WHERE firm_id=$1 AND kind=$2 ORDER BY started_at DESC,run_id DESC LIMIT $3`;
function validateSaved(row,kind,firmId){
 if(row?.kind!==kind||!Number.isSafeInteger(row.requested_limit)||row.requested_limit<1||row.requested_limit>(kind==="news"?100:1000)||
   !Array.isArray(row.requested_feeds)||new Set(row.requested_feeds).size!==row.requested_feeds.length||
   (kind==="news"?(row.requested_feeds.length<1||row.requested_feeds.some(id=>!FEED_IDS.includes(id))):row.requested_feeds.length!==0))fail("NI22_INVALID_HISTORY_ROW");
 const started_at=iso(row.started_at);
 if(row.completed_at===null){if(row.outcome!==null)fail("NI22_INVALID_HISTORY_ROW");return {kind,started_at,completed_at:null,requested_feeds:row.requested_feeds,outcome:null};}
 const completed_at=iso(row.completed_at);if(completed_at<started_at||!row.outcome)fail("NI22_INVALID_HISTORY_ROW");
 const raw=row.outcome;
 let outcome;
 if(raw.status==="execution_unconfirmed"){
  if(JSON.stringify(raw.counts)!=="null"||raw.ok!==false||raw.progress_confirmed!==false||!Array.isArray(raw.feeds)||raw.feeds.length||raw.source_rows!==null||raw.unprocessed!==null)fail("NI22_INVALID_HISTORY_ROW");
  outcome={...UNKNOWN};
 }else{
  if(raw.progress_confirmed!==true||!Array.isArray(raw.feeds))fail("NI22_INVALID_HISTORY_ROW");
  const feedResults=raw.feeds.map(f=>({...f,feed:DEFAULT_FEEDS[FEED_IDS.indexOf(f.feed_id)]}));
  const request={kind,firmId,limit:row.requested_limit,feedIds:row.requested_feeds};
  // Reuse the same reconciliation used at write time. Project only approved fields.
  outcome=sanitizeOutcome({firm_id:firmId,status:raw.status,ok:raw.ok,...raw.counts,
    feed_results:feedResults,feeds_requested:feedResults.length,feeds_completed:feedResults.filter(f=>successfulNews.has(f.status)).length,
    feeds_failed:feedResults.filter(f=>failedNews.has(f.status)).length,feeds_not_attempted:feedResults.filter(f=>f.status===notAttempted).length,
    source_rows:raw.source_rows,unprocessed:raw.unprocessed},request);
  if(kind==="fec"&&raw.feeds.length!==0||(kind==="news"||raw.status==="source_unavailable")&&(raw.source_rows!==null||raw.unprocessed!==null))fail("NI22_INVALID_HISTORY_ROW");
 }
 return {kind,started_at,completed_at,requested_feeds:row.requested_feeds,outcome};
}
function uniqueCount(r,max){if(!Array.isArray(r?.rows)||r.rows.length>max)fail("NI22_INVALID_HISTORY_ROW");return r.rows;}
export async function readHistory(db,firmValue){
 const firmId=positiveFirmId(firmValue);let c,begun=false,discard=false;
 try{
  c=await db.connect();await beginTransaction(c,true);begun=true;await confirmTransaction(c,true);
  await assertFirmExists(c,firmId);
  if(!await checkHistorySchema(c))fail("NI22_HISTORY_SCHEMA_INVALID");
  const groups={};
  for(const kind of ["news","fec"]){
   const rows=uniqueCount(await c.query(HISTORY_SQL,[firmId,kind,HISTORY_LIMIT+1]),HISTORY_LIMIT+1);
   const runs=rows.slice(0,HISTORY_LIMIT).map(r=>validateSaved(r,kind,firmId));
   if(runs.some((r,i)=>i&&r.started_at>runs[i-1].started_at))fail("NI22_INVALID_HISTORY_ROW");
   groups[kind]={runs,truncated:rows.length>HISTORY_LIMIT};
  }
  try{await c.query("ROLLBACK");begun=false;}catch{discard=true;fail("NI22_ROLLBACK_FAILED");}
  return historyReport(groups);
 }finally{if(begun)try{await c.query("ROLLBACK")}catch{discard=true;}if(c)c.release(discard);}
}
function eventFor(run,id){
 if(run.kind==="news"&&!run.requested_feeds.includes(id))return null;
 if(!run.outcome||!run.outcome.progress_confirmed)return {state:"unknown",at:null,status:run.outcome?.status??"running"};
 if(run.kind==="news"){
  const f=run.outcome.feeds.find(f=>f.feed_id===id);
  if(!f||f.status===notAttempted)return null;
  return {state:successfulNews.has(f.status)?"success":"failure",at:f.finished_at,status:f.status,failure_code:f.failure_code,http_status:f.http_status};
 }
 return {state:successfulRuns.has(run.outcome.status)?"success":"failure",at:run.completed_at,status:run.outcome.status,failure_code:run.outcome.ok?null:run.outcome.status==="source_unavailable"?"candidate_source_read_failed":"signal_write_failed",http_status:null};
}
function sourceHistory(group,id){
 const events=[];
 for(const run of group.runs){
  const e=eventFor(run,id);if(e)events.push({...e,run_started_at:run.started_at,run_completed_at:run.completed_at});
 }
 const known=events.filter(e=>e.state!=="unknown");
 const newest=events[0], maxDate=state=>known.filter(e=>e.state===state).map(e=>e.at).sort().at(-1)??null;
 let streak=newest?.state==="unknown"||!newest?null:0,cutoff=false;
 if(streak!==null){
  for(let i=0;i<events.length;i++){
   const e=events[i];
   if(i>0&&(!e.run_completed_at||e.run_completed_at>events[i-1].run_started_at)){streak=null;break;}
   if(e.state!=="failure"){if(e.state==="unknown")cutoff=true;break;}
   streak++;
  }
 }
 let recoveries=0;
 for(let i=0;i+1<events.length;i++){
  const newer=events[i],older=events[i+1];
  if(newer.state==="success"&&older.state==="failure"&&older.run_completed_at&&older.run_completed_at<=newer.run_started_at)recoveries++;
 }
 return {source_id:id,known_attempts:known.length,successful_attempts:known.filter(e=>e.state==="success").length,
  failed_attempts:known.filter(e=>e.state==="failure").length,unconfirmed_runs:events.length-known.length,
  latest_status:newest?.status??"no_history",latest_attempt_completed_at:known[0]?.at??null,
  last_success_at:maxDate("success"),last_failure_at:maxDate("failure"),last_failure_code:known.filter(e=>e.state==="failure").sort((a,b)=>b.at.localeCompare(a.at))[0]?.failure_code??null,last_failure_http_status:known.filter(e=>e.state==="failure").sort((a,b)=>b.at.localeCompare(a.at))[0]?.http_status??null,consecutive_failures:streak,
  failure_streak_lower_bound:streak!==null&&streak>0&&(cutoff||group.truncated&&streak===events.length),
  recovery_events_in_window:recoveries};
}
function summarize(group){
 const confirmed=group.runs.filter(r=>r.outcome?.progress_confirmed),completed=group.runs.filter(r=>r.completed_at!==null);
 return {runs_in_window:group.runs.length,history_truncated:group.truncated,running_or_interrupted:group.runs.length-completed.length,
  unconfirmed_terminal_runs:completed.length-confirmed.length,successful_runs:confirmed.filter(r=>r.outcome.ok).length,
  failed_runs:confirmed.filter(r=>!r.outcome.ok).length,confirmed_counts:Object.fromEntries(counts.map(k=>[k,sum(confirmed.map(r=>r.outcome.counts),k)]))};
}
export function historyReport(groups){
 const sources=[...FEED_IDS.map(id=>sourceHistory(groups.news,id)),sourceHistory(groups.fec,FEC_ID)];
 const totals={news:summarize(groups.news),fec:summarize(groups.fec)};
 return {...base,schema:"ni22-ingestion-history-v1",ok:true,status:totals.news.runs_in_window+totals.fec.runs_in_window===0?"no_history_yet":"history_read_complete",
  scope:"explicit_authorized_firm_aggregate_only",read_only_transaction_confirmed:true,database_connections:1,database_writes:0,
  ingestion_performed:false,run_window_per_kind:HISTORY_LIMIT,inventory:totals,sources,
  interpretation:{
   history:"History starts after NI.2.2 activation; no historical runs were backfilled.",
   success:"An importer attempt completed without source/write failure; may have inserted zero records.",
   freshness:"Ingestion outcome is not independent source freshness or verification.",
   failures:"Consecutive failures use recent run-start order; unconfirmed or overlapping runs stop a streak; explicitly unattempted feeds are not failures.",
   recovery:"Confirmed failure followed by non-overlapping success within the bounded window only.",
   interruption:"A running row may still be active or may have stopped unexpectedly; no automatic reconciliation or retry."
  }};
}
