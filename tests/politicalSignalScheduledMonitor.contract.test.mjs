import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {parseArgs,explicitFirm,configPolicy,previewReport,runScheduledMonitor,LOCK_NAMESPACE} from "../services/politicalSignalScheduledMonitor.mjs";
import {monitorAlerts,MAX_ALERTS} from "../services/politicalSignalAlertMonitor.mjs";
import {COLUMNS,CONSTRAINTS} from "../services/politicalSignalAlertSchema.mjs";
import {COLUMNS as HC,CONSTRAINTS as HK,CREATE_INDEX_SQL as HI} from "../services/politicalSignalHistorySchema.mjs";
import {INDEX_PREDICATE} from "../services/politicalSignalIntegrity.mjs";
import {readInventory,probeFeeds,FEED_IDS} from "../services/politicalSignalReliability.mjs";
import {readHistory} from "../services/politicalSignalIngestionHistory.mjs";
import {readQuality,OVERLAP_SQL,ISSUES} from "../services/politicalSignalDataQuality.mjs";
import {DEFAULT_FEEDS} from "../services/politicalSignalNewsCore.mjs";

const now="2026-12-29T21:00:00.000Z";
function counts({legacy=true,extra=0}={}){
 const n=legacy?2:0;
 return {total:1695+n+extra,news:690+n+extra,non_news:1005,fec_or_fundraising:1005,source_groups:229,news_source_groups:228,missing_source_label:0,
 ...Object.fromEntries(ISSUES.map(([k])=>[k,n])),
 non_string_keys:0,whitespace_keys:0,oversized_keys:0,duplicate_key_groups:0,duplicate_key_extra_rows:0,
 duplicate_news_url_groups:0,duplicate_news_url_extra_rows:0,news_other_feed_tag:0,news_approved_feed_tag:690+extra,
 missing_or_invalid_recorded_time:0,future_recorded_time:0,missing_or_invalid_observed_time:0,future_observed_time:0,
 news_recorded_72h:75+n+extra,news_recorded_7d:690+n+extra,fec_recorded_7d:1005};
}
function fixture(o={}){
 let peak=0,leased=0,seq=0,inventoryRead=0,clock=Date.parse(now);
 const alerts=structuredClone(o.alerts??[]),calls=[],releases=[];
 const result=rows=>({rows});
 const db={async connect(){
  const n=++seq;leased++;peak=Math.max(peak,leased);assert.ok(leased<=3);
  let ro=null,isolation=null,staged=null,kind=null;
  return {
   async query(sql,args=[]){
    calls.push({n,kind,sql,args});
    if(sql.startsWith("BEGIN")){ro=sql.endsWith("READ ONLY");isolation=sql.includes("REPEATABLE READ")?"repeatable read":"read committed";staged=structuredClone(alerts);if(ro&&isolation==="read committed")kind="coordinator";return result([])}
    if(sql.startsWith("SET LOCAL"))return result([]);
    if(sql.includes("current_setting('transaction_read_only')"))return result([{read_only:o.badTx&&kind==="coordinator"?"off":ro?"on":"off",isolation,timezone:"UTC",row_security:"off"}]);
    if(sql.startsWith("SELECT id FROM public.firms"))return result(args[0]===7&&!o.badFirm?[{id:7}]:[]);
    if(sql.includes("pg_try_advisory_xact_lock")){
     if(args[0]===LOCK_NAMESPACE){assert.equal(kind,"coordinator");assert.equal(ro,true);assert.equal(args[1],7);return result([{locked:!o.busy}])}
     assert.deepEqual(args,[230023,7]);assert.equal(ro,false);return result([{locked:!o.writerBusy}]);
    }
    if(sql.includes("NI21 schema"))return result([{valid:!o.badSchema}]);
    if(sql.includes("pg_get_expr(i.indpred"))return result([{valid:!o.badIndex,amname:"btree",first_key:"firm_id",second_key:"metadata->>'dedupe_key'",predicate:INDEX_PREDICATE}]);
    if(sql.includes("NI21 inventory")){
     assert.equal(ro,true);assert.deepEqual(args,[7,DEFAULT_FEEDS]);inventoryRead++;
     if(o.failQuality&&inventoryRead===1)throw Error("secret db password");
     return result([counts({legacy:o.legacy!==false,extra:o.differentSnapshot&&inventoryRead>1?1:0})]);
    }
    if(sql===OVERLAP_SQL){
     assert.equal(ro,true);assert.deepEqual(args,[7]);
     return result([{mask:0,n:"690",provenance:"no_stored_method",manual_label:false},...(o.legacy===false?[]:[{mask:31,n:"2",provenance:"no_stored_method",manual_label:true}])]);
    }
    if(sql.includes("NI21 feed inventory")){
     assert.equal(ro,true);const extra=o.differentSnapshot?1:0;
     return result(FEED_IDS.map((_,i)=>({position:i+1,stored_records:[173+extra,173,172,172][i],recorded_72h:[20,20,20,15][i]})));
    }
    if(sql.includes("NI23 alert relation"))return result([{valid:!o.badAlertSchema}]);
    if(sql.includes("NI23 alert columns"))return result(COLUMNS.map(([name,type,required])=>({name,type,required,unexpected_default:false})));
    if(sql.includes("NI23 alert constraints"))return result(CONSTRAINTS.map(([name,type,definition])=>({name,type,definition,validated:true,deferrable:false})));
    if(sql.includes("NI23 alert primary index"))return result([{valid:true,first_key:"firm_id",second_key:"alert_key"}]);
    if(sql.includes("NI22 history relation"))return result([{valid:!o.badHistory}]);
    if(sql.includes("NI22 history columns"))return result(HC.map(([name,type,required])=>({name,type,required,unexpected_default:false})));
    if(sql.includes("NI22 history constraints"))return result(HK.map(([name,type,definition])=>({name,type,definition,validated:true,deferrable:false})));
    if(sql.includes("NI22 history index"))return result([{valid:true,definition:HI}]);
    if(sql.includes("NI22 scoped run history")){assert.equal(ro,true);assert.equal(args[0],7);return result(o.history?.[args[1]]??[])}
    if(sql.includes("FROM public.political_signal_ingestion_runs_ni22")&&sql.includes("ORDER BY started_at")){assert.equal(ro,true);assert.equal(args[0],7);return result([])}
    if(sql==="SELECT clock_timestamp() AS as_of")return result([{as_of:new Date(clock+=1000)}]);
    if(sql.includes("NI23 scoped alerts")){assert.deepEqual(args,[7,MAX_ALERTS+1]);return result(staged.filter(x=>x.firm_id===7))}
    if(sql.includes("NI23 open alert")||sql.includes("NI23 update alert")){
     assert.equal(ro,false);assert.equal(args[0],7);
     if(o.writeFail)throw Error("secret");
     const [firm_id,alert_key,state,severity,reason,activation_count,first_detected_at,last_observed_at,last_changed_at]=args;
     const r={firm_id,alert_key,state,severity,reason,activation_count,first_detected_at,last_observed_at,last_changed_at};
     const i=staged.findIndex(x=>x.firm_id===firm_id&&x.alert_key===alert_key);
     if(i<0)staged.push(r);else staged[i]=r;
     return result([{alert_key}]);
    }
    if(sql==="COMMIT"){assert.equal(ro,false);if(o.commitFail)throw Error("uncertain");alerts.splice(0,alerts.length,...staged);return result([])}
    if(sql==="ROLLBACK"){if(o.releaseFail&&kind==="coordinator")throw Error("secret");staged=null;return result([])}
    throw Error("unexpected SQL: "+sql);
   },release(destroy){leased--;releases.push({n,kind,destroy})}
  };
 }};
 return {db,calls,releases,alerts,get peak(){return peak},get leased(){return leased}};
}
const actual={quality:readQuality,inventory:readInventory,history:readHistory,monitor:monitorAlerts,probe:probeFeeds};
const cli="scripts/runPoliticalSignalMonitorNI26.mjs";
const run=(f,opts={},deps=actual)=>runScheduledMonitor(f.db,{mode:"audit",firmId:7,...opts},deps);
function fetcher(statuses=[200,200,200,200]){
 const attempts=[];
 return {attempts,fetch:async(url,opts)=>{
  const i=attempts.length;attempts.push(url);assert.equal(url,DEFAULT_FEEDS[i]);assert.equal(opts.maxRedirects,0);assert.equal(opts.proxy,false);assert.equal(opts.timeout,15000);assert.equal(opts.maxContentLength,2097152);assert.ok(opts.signal instanceof AbortSignal);
  const status=statuses[i];return {status,data:status===200?'<rss><channel><item><title>Example article</title><link>https://example.org/item</link><pubDate>'+new Date(Date.now()-3600000).toUTCString()+'</pubDate></item></channel></rss>':"not RSS"};
 }};
}
test("strict CLI, explicit firm and policy; offline preview never loads credentials or connects",()=>{
 assert.deepEqual(parseArgs(["--record","--probe-feeds"]),{mode:"record",probe:true});
 for(const a of [[],["--preview","--probe-feeds"],["--record","--probe-feeds","--probe-feeds"],["--audit","--firm=7"],["--apply"],["--record","--url=https://example.org"]])assert.throws(()=>parseArgs(a),/NI26_INVALID_ARGUMENT/);
 for(const v of [null,undefined,0,"7 OR x",true])assert.throws(()=>explicitFirm(v),/NI26_EXPLICIT_FIRM_REQUIRED/);
 assert.throws(()=>configPolicy({NI23_FAILURE_THRESHOLD:"1"}),/NI26_INVALID_POLICY/);
 for(const [args,rc] of [[["--preview"],0],[["--record"],1],[["--audit","--url=x"],1]]){
  const p=spawnSync(process.execPath,[cli,...args],{encoding:"utf8",env:{...process.env,NI26_FIRM_ID:"",DATABASE_URL:"invalid"}});
  assert.equal(p.status,rc,p.stderr);const r=JSON.parse(p.stdout);assert.equal(r.database_connections,0);assert.equal(r.database_writes,0);assert.equal(r.provider_requests,0);
 }
 assert.equal(previewReport().maximum_rss_request_attempts_per_run,4);
});
test("real NI21/22/23/25 services: audit reads scoped aggregates; warnings exit zero; no record writes, no probes",async()=>{
 const f=fixture(),r=await run(f);
 assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.status,"scheduled_audit_complete");assert.equal(r.health,"warning");assert.equal(r.exit_code,0);
 assert.equal(r.inventory.total,1697);assert.equal(r.quality.affected_news_records,2);assert.equal(r.quality.missing_field_observations,10);
 assert.equal(r.ingestion_history.status,"no_history_yet");assert.equal(r.alerts.stored_state.active,0);assert.equal(r.alerts.projected_state.warning,10);
 assert.equal(r.alerts.transitions_applied,false);assert.equal(r.database_writes,0);assert.equal(r.provider_requests,0);assert.equal(r.source_probes_performed,false);
 assert.equal(r.inventory_quality_counts_agree,true);assert.equal(f.peak,3);assert.equal(f.leased,0);assert.ok(!f.calls.some(x=>/INSERT INTO|UPDATE public|DELETE FROM|CREATE TABLE|^COMMIT$/.test(x.sql)));
 assert.equal(f.calls.filter(x=>x.sql===OVERLAP_SQL).length,1);assert.ok(!f.calls.some(x=>x.sql.includes("private review")));
 assert.doesNotMatch(JSON.stringify(r),/example\.org|row_sha256|Private review|POLITICAL SIGNAL ACCEPTANCE/);
});
test("record applies only alert rows, preserves another firm's alerts, repeats refresh without duplicate keys",async()=>{
 const other={firm_id:8,alert_key:"NEWS_MISSING_LINK:firm",state:"active",severity:"warning",reason:"NEWS_MISSING_LINK",activation_count:1,first_detected_at:now,last_changed_at:now,last_observed_at:now};
 const f=fixture({alerts:[other]});const first=await run(f,{mode:"record"});assert.equal(first.ok,true,JSON.stringify(first));assert.equal(first.alert_commit_outcome,"committed");
 assert.equal(first.status,"scheduled_alerts_recorded");assert.equal(first.alert_records_written,10);assert.equal(first.alerts.stored_state.active,10);
 assert.deepEqual(f.alerts.find(x=>x.firm_id===8),other);
 const second=await run(f,{mode:"record"});assert.equal(second.ok,true,JSON.stringify(second));assert.equal(second.alerts.transitions.opened,0);assert.equal(second.alerts.transitions.refreshed,10);
 assert.equal(f.alerts.filter(x=>x.firm_id===7).length,10);assert.equal(second.signal_records_changed,0);assert.equal(second.automatic_repairs,0);assert.equal(second.ingestion_records_changed,0);
});
test("real RSS parser and transport wrapper: four attempts exactly, partial rate-limit remains warning, zero FEC calls",async()=>{
 const f=fixture(),t=fetcher([200,429,200,200]);const r=await run(f,{mode:"record",probe:true,fetchFeed:t.fetch});
 assert.equal(r.ok,true,JSON.stringify(r));assert.deepEqual(t.attempts,DEFAULT_FEEDS);assert.equal(r.exit_code,0);assert.equal(r.provider_requests,4);assert.equal(r.fec_provider_requests,0);
 assert.equal(r.source_probe_cycle_completed,true);assert.equal(r.alerts.source_probes[1].status,"rate_limited");assert.ok(r.alerts.active_conditions.some(x=>x.alert_key==="RSS_PROBE_FAILURE:senate_races"));
 assert.doesNotMatch(JSON.stringify(r),/news\.google\.com|https:\/\/example\.org/);
});
test("all four probes failed is committed critical exit 2; no-probe check retains old critical; later recovery resolves",async()=>{
 const f=fixture(),bad=fetcher([503,503,503,503]);const first=await run(f,{mode:"record",probe:true,fetchFeed:bad.fetch});
 assert.equal(first.ok,true,JSON.stringify(first));assert.equal(first.exit_code,2);assert.equal(first.health,"critical");assert.equal(first.alert_commit_outcome,"committed");
 assert.ok(first.alerts.active_conditions.some(x=>x.alert_key==="ALL_RSS_PROBES_FAILED:firm"));
 const held=await run(f,{mode:"record"});assert.equal(held.ok,true,JSON.stringify(held));assert.equal(held.exit_code,2);assert.ok(held.alerts.retained_active_unobserved.includes("ALL_RSS_PROBES_FAILED:firm"));
 const good=fetcher();const recover=await run(f,{mode:"record",probe:true,fetchFeed:good.fetch});assert.equal(recover.ok,true,JSON.stringify(recover));assert.equal(recover.exit_code,0);
 assert.equal(f.alerts.find(x=>x.alert_key==="ALL_RSS_PROBES_FAILED:firm").state,"resolved");assert.ok(recover.alerts.active_conditions.some(x=>x.alert_key==="NEWS_MISSING_LINK:firm"));
});
test("missing index is a critical observed condition, not suppressed as expected warning",async()=>{
 const f=fixture({badIndex:true});const r=await run(f,{mode:"record"});
 assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.exit_code,2);assert.equal(r.quality.index_verified,false);assert.ok(r.alerts.active_conditions.some(x=>x.alert_key==="DEDUPE_INDEX_MISSING_OR_INVALID:firm"));
});
test("fresh inventory changes across independent snapshots are shown and not mistaken for a single reconciliation",async()=>{
 const f=fixture({differentSnapshot:true});const r=await run(f);
 assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.inventory_quality_counts_agree,false);assert.equal(r.atomic_snapshot_across_services,false);assert.equal(r.inventory.news,693);assert.equal(r.quality.news_records,692);
});
test("busy, invalid transaction and missing tenant fail before quality, provider or record actions",async()=>{
 for(const [opt,code] of [[{busy:true},"NI26_LOCK_BUSY"],[{badTx:true},"NI26_TRANSACTION_INVALID"],[{badFirm:true},"NI26_CASE_FIRM_NOT_FOUND"]]){
  const f=fixture(opt),t=fetcher(),r=await run(f,{mode:"record",probe:true,fetchFeed:t.fetch});
  assert.equal(r.ok,false);assert.equal(r.code,code);assert.equal(r.exit_code,1);assert.equal(r.database_writes,0);assert.equal(r.provider_requests,0);assert.equal(t.attempts.length,0);assert.equal(r.alert_monitor_invoked,false);assert.equal(f.leased,0);
 }
});
test("quality failure blocks alert engine; writer lock or schema failure stops before network",async()=>{
 for(const opt of [{failQuality:true},{writerBusy:true},{badAlertSchema:true},{badHistory:true}]){
  const f=fixture(opt),t=fetcher(),r=await run(f,{mode:"record",probe:true,fetchFeed:t.fetch});
  assert.equal(r.ok,false);assert.equal(r.exit_code,1);assert.equal(r.database_writes,0,JSON.stringify(r));assert.equal(r.provider_requests,0);assert.equal(t.attempts.length,0);
  assert.doesNotMatch(JSON.stringify(r),/secret db password/);assert.equal(f.alerts.length,0);assert.equal(f.leased,0);
 }
});
test("malformed successful monitor result after record is uncertain, not fake zero; known failed commit retained",async()=>{
 const f=fixture(),r=await run(f,{mode:"record"},{...actual,monitor:async()=>({ok:true,phase:"wrong",database_writes:0})});
 assert.equal(r.ok,false);assert.equal(r.database_writes,null);assert.equal(r.alert_commit_outcome,"unconfirmed");assert.equal(r.manual_review_required,true);
 const f2=fixture({commitFail:true}),r2=await run(f2,{mode:"record"});
 assert.equal(r2.ok,false);assert.equal(r2.database_writes,null,JSON.stringify(r2));assert.equal(r2.alert_commit_outcome,"unconfirmed");assert.equal(r2.upstream_alert_stage,"commit");
 const f3=fixture({writeFail:true}),r3=await run(f3,{mode:"record"});
 assert.equal(r3.ok,false);assert.equal(r3.database_writes,0);assert.equal(r3.alert_commit_outcome,"not_committed");
});
test("failed coordinator release after alert commit preserves confirmed writes and reports execution failure",async()=>{
 const f=fixture({releaseFail:true}),r=await run(f,{mode:"record"});
 assert.equal(r.ok,false,JSON.stringify(r));assert.equal(r.code,"NI26_LOCK_RELEASE_FAILED");assert.equal(r.exit_code,1);assert.equal(r.alert_commit_outcome,"committed");assert.equal(r.database_writes,10);
 assert.equal(f.releases.find(x=>x.kind==="coordinator").destroy,true);
});
test("custom probe adapter cannot request arbitrary hosts or bypass four fixed attempts",async()=>{
 const f=fixture(),t=fetcher(),r=await run(f,{mode:"record",probe:true,fetchFeed:t.fetch},{...actual,probe:async fn=>{try{await fn("https://example.com",{})}catch{}return []}});
 assert.equal(r.ok,false);assert.equal(r.database_writes,0);assert.equal(r.provider_requests,0);assert.equal(t.attempts.length,0);assert.equal(f.alerts.length,0);
});

test("confirmed history failure streak from actual NI22 rows alerts critically, then later success resolves without importing",async()=>{
 const zero={scanned:0,inserted:0,skipped:0,withheld:0,failed:0};
 const row=(kind,hour,success)=>{
  const start=new Date(Date.parse(now)-hour*3600000).toISOString(),end=new Date(Date.parse(start)+60000).toISOString();
  const news=kind==="news",feeds=news?FEED_IDS.map(feed_id=>({feed_id,status:"no_source_items",started_at:start,finished_at:end,failure_code:null,http_status:200,...zero})):[];
  return {kind,started_at:new Date(start),completed_at:new Date(end),requested_limit:5,requested_feeds:news?[...FEED_IDS]:[],
   outcome:{status:!success?"source_unavailable":news?"no_source_items":"no_source_rows",ok:success,counts:{...zero},feeds,source_rows:news||!success?null:0,unprocessed:news||!success?null:0,progress_confirmed:true}};
 };
 const history={news:[row("news",5,true)],fec:[row("fec",4,false),row("fec",5,false),row("fec",6,false)]};
 const f=fixture({history,legacy:false});
 const first=await run(f,{mode:"record"});
 assert.equal(first.ok,true,JSON.stringify(first));assert.equal(first.exit_code,2);
 assert.equal(first.ingestion_history.runs.fec.failed_runs,3);
 assert.equal(first.ingestion_history.sources[4].consecutive_failures,3);
 assert.ok(first.alerts.active_conditions.some(x=>x.alert_key==="INGESTION_ATTEMPT_FAILED:fec_candidate_records"&&x.severity==="critical"));
 history.fec.unshift(row("fec",1,true));
 const next=await run(f,{mode:"record"});
 assert.equal(next.ok,true,JSON.stringify(next));assert.equal(next.exit_code,0);assert.equal(next.health,"no_active_alerts");
 assert.equal(next.ingestion_history.sources[4].recovery_events_in_window,1);assert.equal(next.ingestion_history.sources[4].latest_status,"no_source_rows");
 assert.equal(f.alerts.find(x=>x.alert_key==="INGESTION_ATTEMPT_FAILED:fec_candidate_records").state,"resolved");
 assert.equal(next.provider_requests,0);assert.equal(next.signal_records_changed,0);
});
