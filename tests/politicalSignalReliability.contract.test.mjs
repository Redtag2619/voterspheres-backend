import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import {
 FEED_IDS, POLICY, parseArgs, explicitFirm, previewReport, failureReport, validateInventory, validateFeeds,
 readInventory, buildReport, probeFeeds, INVENTORY_SQL, FEED_SQL
} from "../services/politicalSignalReliability.mjs";
import { DEFAULT_FEEDS, RSS_REQUEST_OPTIONS } from "../services/politicalSignalNewsCore.mjs";
import { INDEX_NAME, INDEX_PREDICATE } from "../services/politicalSignalIntegrity.mjs";

const cli=fileURLToPath(new URL("../scripts/monitorPoliticalSignalReliability.mjs",import.meta.url));
const row=(patch={})=>({
 total:20,news:12,non_news:8,fec_or_fundraising:8,source_groups:8,news_source_groups:7,
 missing_source_label:0,news_missing_link:0,news_missing_publication_metadata:0,news_unclassified:0,news_missing_key:0,
 non_string_keys:0,whitespace_keys:0,oversized_keys:0,duplicate_key_groups:0,duplicate_key_extra_rows:0,
 duplicate_news_url_groups:0,duplicate_news_url_extra_rows:0,news_without_feed_tag:0,news_other_feed_tag:0,news_approved_feed_tag:12,
 missing_or_invalid_recorded_time:0,future_recorded_time:0,missing_or_invalid_observed_time:0,future_observed_time:0,
 news_recorded_72h:8,news_recorded_7d:10,fec_recorded_7d:0,...patch
});
const feedRows=()=>FEED_IDS.map((_,i)=>({position:i+1,stored_records:"3",recorded_72h:"2"}));
const snapshot=(patch={},indexValid=true,feeds=feedRows())=>{
 const inventory=validateInventory(row(patch));return {inventory,feedInventory:validateFeeds(feeds,inventory),indexValid};
};
function fixture({raw=row(),feed=feedRows(),index=true,firm=true,readonly=true,validSchema=true,breakOn=null,rollbackBroken=false}={}){
 const calls=[],releases=[];
 const db={async connect(){
  calls.push(["connect"]);
  return {async query(sql,params){
   calls.push([sql,params]);
   if((breakOn&&sql.includes(breakOn))||(rollbackBroken&&sql==="ROLLBACK"))throw Object.assign(Error("sensitive detail"),{code:"42P01"});
   if(sql.startsWith("SELECT current_setting"))return {rows:[{read_only:readonly?"on":"off",isolation:"repeatable read",timezone:"UTC",row_security:"off"}]};
   if(sql.includes("NI21 schema"))return {rows:[{valid:validSchema}]};
   if(sql.includes("SELECT id FROM public.firms"))return {rows:firm?[{id:7}]:[]};
   if(sql.includes("pg_get_indexdef"))return {rows:index?[{valid:true,amname:"btree",first_key:"firm_id",second_key:"(metadata ->> 'dedupe_key'::text)",predicate:INDEX_PREDICATE}]:[]};
   if(sql.includes("NI21 inventory"))return {rows:[raw]};
   if(sql.includes("NI21 feed inventory"))return {rows:feed};
   return {rows:[]};
  },release(discard){releases.push(discard)}};
 }};
 return {db,calls,releases};
}
test("strict operator modes and explicit firm required",()=>{
 assert.deepEqual(parseArgs(["--preview"]),{mode:"preview",probe:false});
 assert.deepEqual(parseArgs(["--audit","--probe-feeds"]),{mode:"audit",probe:true});
 for(const x of [[],["--apply"],["--audit","--firm=7"],["--probe-feeds"],["--preview","--probe-feeds"],["--audit","--probe-feeds","--limit=99"]])assert.throws(()=>parseArgs(x),{code:"NI21_INVALID_ARGUMENT"});
 for(const x of [null,undefined,"",0,"7 OR 1=1",-1,[],2147483648])assert.throws(()=>explicitFirm(x),{code:"NI21_EXPLICIT_FIRM_REQUIRED"});
 assert.equal(explicitFirm("7"),7);
});
test("CLI preview and invalid modes load no installed DB packages or provider",()=>{
 for(const [args,code] of [[["--preview"],0],[["--apply"],1]]){
  const p=spawnSync(process.execPath,[cli,...args],{encoding:"utf8",env:{...process.env,DATABASE_URL:"invalid",NI21_FIRM_ID:"invalid"}});
  assert.equal(p.status,code,p.stderr);const r=JSON.parse(p.stdout);
  assert.equal(r.database_writes,0);assert.equal(r.deployments,0);
  if(code===0){assert.equal(r.database_connections,0);assert.equal(r.source_network_requests,0);}
 }
});
test("single client read-only transaction verifies schema, index and actual firm before bound tenant reads",async()=>{
 const f=fixture(),s=await readInventory(f.db,"7");
 assert.equal(s.indexValid,true);assert.equal(s.inventory.news,12);
 assert.equal(f.calls[1][0],"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
 assert.match(f.calls.find(x=>x[0].includes("NI21 schema"))[0],/pg_catalog/);
 assert.deepEqual(f.calls.find(x=>x[0].includes("NI21 inventory"))[1],[7,DEFAULT_FEEDS]);
 assert.deepEqual(f.calls.find(x=>x[0].includes("NI21 feed inventory"))[1],[7,DEFAULT_FEEDS]);
 assert.match(INVENTORY_SQL,/FROM public\.political_signals WHERE firm_id=\$1/);
 assert.match(FEED_SQL,/FROM public\.political_signals WHERE firm_id=\$1 AND signal_type='news'/);
 assert.equal(f.calls.at(-1)[0],"ROLLBACK");assert.deepEqual(f.releases,[false]);
});
test("missing firm, bad read-only state, schema drift and missing index handled without writing",async()=>{
 for(const [opts,code] of [[{firm:false},"NI21_FIRM_NOT_FOUND"],[{readonly:false},"NI21_NOT_READ_ONLY"],[{validSchema:false},"NI21_SCHEMA_MISMATCH"]]){
  const f=fixture(opts);await assert.rejects(readInventory(f.db,7),{code});
  assert.ok(!f.calls.some(x=>x[0].includes("NI21 inventory")));assert.equal(f.calls.at(-1)[0],"ROLLBACK");assert.deepEqual(f.releases,[false]);
 }
 const f=fixture({index:false});const s=await readInventory(f.db,7);assert.equal(s.indexValid,false);assert.equal(buildReport(s).exit_code,2);
});
test("invalid scope does not connect; query error rolls back; broken rollback discards",async()=>{
 const bad=fixture();await assert.rejects(readInventory(bad.db,"bad"));assert.equal(bad.calls.length,0);
 const f=fixture({breakOn:"NI21 inventory"});await assert.rejects(readInventory(f.db,7),{code:"NI21_DB_READ_FAILED"});assert.deepEqual(f.releases,[false]);
 const b=fixture({rollbackBroken:true});await assert.rejects(readInventory(b.db,7),{code:"NI21_ROLLBACK_FAILED"});assert.deepEqual(b.releases,[true]);
});
test("bigint counts converted safely and malformed totals or feed partitions rejected",()=>{
 const s=validateInventory(Object.fromEntries(Object.entries(row()).map(([k,v])=>[k,String(v)])));
 assert.equal(s.total,20);
 for(const p of [{news:11},{total:"9007199254740992"},{source_groups:-1},{news_source_groups:9},{news_approved_feed_tag:11},{news_recorded_72h:11},{duplicate_key_groups:2,duplicate_key_extra_rows:1},{fec_recorded_7d:9},{news_missing_link:null}])assert.throws(()=>validateInventory(row(p)),{code:"NI21_BAD_COUNTS"});
 for(const rows of [[],feedRows().map(r=>({...r,position:1})),feedRows().map(r=>({...r,stored_records:4})),feedRows().map(r=>({...r,recorded_72h:3}))])assert.throws(()=>validateFeeds(rows,s),{code:"NI21_BAD_FEED_COUNTS"});
});
test("empty tenant is not healthy, missing raw data is not replaced with false success",()=>{
 const raw=Object.fromEntries(Object.keys(row()).map(k=>[k,0]));
 const s=validateInventory(raw),f=validateFeeds(FEED_IDS.map((_,i)=>({position:i+1,stored_records:0,recorded_72h:0})),s);
 const r=buildReport({inventory:s,feedInventory:f,indexValid:true});
 assert.equal(r.status,"warning");assert.equal(r.exit_code,0);assert.ok(r.alerts.some(a=>a.code==="NO_STORED_NEWS"));
});
test("healthy inventory-only report distinguishes freshness and ingestion history",()=>{
 const r=buildReport(snapshot());assert.equal(r.status,"healthy");assert.equal(r.exit_code,0);
 assert.equal(r.source_network_requests,0);assert.equal(r.feed_probes,null);assert.equal(r.source_probe_performed,false);
 assert.equal(r.ingestion_run_history_available,false);assert.equal(r.source_content_independently_verified,false);
 assert.equal(r.database_writes,0);assert.equal(r.notifications_sent,0);assert.equal(r.index.name,INDEX_NAME);
});
test("legacy quality issues are warnings; unsafe keys and duplicates critical",()=>{
 const warning=buildReport(snapshot({news_missing_key:1,news_missing_publication_metadata:2,duplicate_news_url_groups:1,duplicate_news_url_extra_rows:1}));
 assert.equal(warning.status,"warning");assert.equal(warning.exit_code,0);
 const critical=buildReport(snapshot({duplicate_key_groups:1,duplicate_key_extra_rows:1}));
 assert.equal(critical.status,"critical");assert.equal(critical.exit_code,2);
});
test("no recent stored records warns but does not report failed ingestion",()=>{
 const r=buildReport(snapshot({news_recorded_72h:0},true,feedRows().map(x=>({...x,recorded_72h:0}))));
 assert.equal(r.status,"warning");assert.ok(r.alerts.some(x=>x.code==="NO_NEWS_RECORDED_WITHIN_72H"));
 assert.ok(!r.alerts.some(x=>x.code.includes("FAILED")));assert.equal(r.ingestion_run_history_available,false);
});
const now=Date.UTC(2026,11,29,12);
const rss=(date="Tue, 29 Dec 2026 11:00:00 GMT",url="https://news.google.com/test",title="Article")=>`<rss><channel><item><title>${title}</title><link>${url}</link><pubDate>${date}</pubDate></item></channel></rss>`;
test("explicit feed probe is restricted to fixed feeds, bounded options, no redirects or raw content",async()=>{
 const seen=[];
 const p=await probeFeeds(async(url,opts)=>{
  seen.push(url);assert.equal(opts.timeout,RSS_REQUEST_OPTIONS.timeout);assert.equal(opts.maxRedirects,0);assert.equal(opts.proxy,false);
  assert.ok(opts.signal instanceof AbortSignal);assert.equal(opts.maxContentLength,2097152);
  return {status:200,data:rss()};
 },now);
 assert.deepEqual(seen,DEFAULT_FEEDS);assert.ok(p.every(x=>x.status==="recent_sample"&&x.latest_sample_age_hours===1));
 assert.doesNotMatch(JSON.stringify(p),/news\.google|Article|<rss/);
 const r=buildReport(snapshot(),p);assert.equal(r.status,"healthy");assert.equal(r.source_network_requests,4);
});
test("rate limit, redirect, timeout and invalid RSS are distinct failures; all fail becomes critical",async()=>{
 let i=0;const p=await probeFeeds(async()=>{
  switch(i++){case 0:return {status:429};case 1:return {status:302};case 2:throw Object.assign(Error("private"),{code:"ETIMEDOUT"});default:return {status:200,data:"<html>private</html>"};}
 },now);
 assert.deepEqual(p.map(x=>x.status),["rate_limited","http_failed","timeout","rss_rejected"]);
 assert.doesNotMatch(JSON.stringify(p),/private/);
 const r=buildReport(snapshot(),p);assert.equal(r.status,"critical");assert.equal(r.exit_code,2);
 assert.ok(r.alerts.some(a=>a.code==="ALL_RSS_PROBES_FAILED"));
});
test("empty, stale, unknown dates and unsafe URLs do not claim feed freshness",async()=>{
 let i=0;const bodies=["<rss><channel></channel></rss>",rss("Sun, 20 Dec 2026 12:00:00 GMT"),rss(""),rss("Tue, 29 Dec 2026 11:00:00 GMT","javascript:alert(1)")];
 const p=await probeFeeds(async()=>({status:200,data:bodies[i++]}),now);
 assert.deepEqual(p.map(x=>x.status),["empty_feed","stale_sample","date_unavailable","no_usable_items"]);
 assert.equal(buildReport(snapshot(),p).status,"warning");assert.equal(p[2].latest_sample_age_hours,null);
});
test("partial source failure is warning, one source cannot mask other failure",async()=>{
 let i=0;const p=await probeFeeds(async()=>++i===1?{status:503}:{status:200,data:rss()},now);
 const r=buildReport(snapshot(),p);assert.equal(r.status,"warning");assert.ok(r.alerts.some(x=>x.code==="RSS_HTTP_FAILED"));
});
test("sample is limited to 100, future and zone-free dates are not verified",async()=>{
 const many="<rss><channel>"+rss().match(/<item>.*<\/item>/)[0].repeat(101)+"</channel></rss>";
 let i=0;const bodies=[many,rss("Tue, 29 Dec 2026 13:00:00 GMT"),rss("2026-12-29T11:00:00"),rss()];
 const p=await probeFeeds(async()=>({status:200,data:bodies[i++]}),now);
 assert.equal(p[0].sampled_items,POLICY.probe_item_limit);assert.equal(p[1].status,"date_unavailable");assert.equal(p[2].status,"date_unavailable");
});
test("sanitized failure does not relay arbitrary provider or database errors",()=>{
 const r=failureReport(Object.assign(Error("postgres://secret"),{code:"SECRET"}));
 assert.equal(r.exit_code,1);assert.equal(r.code,"NI21_INTERNAL_ERROR");assert.doesNotMatch(JSON.stringify(r),/secret|SECRET/);
});
test("CLI does not invoke write, importer, or arbitrary network actions",()=>{
 const source=fs.readFileSync(cli,"utf8");
 assert.doesNotMatch(source,/importNewsNarrativeSignals|importPoliticalSignalsFromFec|fetch\(|\.post\(|INSERT INTO|UPDATE public/);
 assert.match(source,/connectionTimeoutMillis:5000/);
 assert.match(source,/await pool\.end\(\);pool=null/);
 assert.match(source,/if\(args\.probe\)/);
});
