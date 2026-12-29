// NI.2.1: one explicitly scoped tenant, no writes, no ingestion, no article disclosure.
import { positiveFirmId, assertFirmExists, checkIndex, INDEX_NAME, safeArticleUrl } from "./politicalSignalIntegrity.mjs";
import { DEFAULT_FEEDS, RSS_REQUEST_OPTIONS, readFeed } from "./politicalSignalNewsCore.mjs";

export const PHASE="NI.2.1", BUILD="NI21-INTELLIGENCE-RELIABILITY-1";
export const FEED_IDS=Object.freeze(["national_elections","senate_races","governor_races","campaign_finance"]);
export const POLICY=Object.freeze({recent_record_hours:72,new_record_window_days:7,probe_freshness_hours:72,probe_item_limit:100,probe_timeout_ms:15000});
const base=Object.freeze({phase:PHASE,build:BUILD,schema:"ni21-intelligence-reliability-v1",database_writes:0,schema_changes:0,signals_created:0,automatic_ingestion_performed:false,deployments:0,authorization_to_deploy:false,source_content_independently_verified:false,ingestion_run_history_available:false,notifications_sent:0});
const error=code=>Object.assign(new Error(code),{code});
const fail=code=>{throw error(code)};
const safeCodes=new Set(["NI21_INVALID_ARGUMENT","NI21_EXPLICIT_FIRM_REQUIRED","NI21_FIRM_NOT_FOUND","NI21_BAD_RESULT","NI21_BAD_COUNTS","NI21_BAD_FEED_COUNTS","NI21_NOT_READ_ONLY","NI21_SCHEMA_MISMATCH","NI21_DB_READ_FAILED","NI21_ROLLBACK_FAILED","NI21_DATABASE_CONFIG_REQUIRED","NI21_STARTUP_FAILED","NI21_PROBE_CONFIG_MISMATCH","NI21_INTERNAL_ERROR"]);
export function sanitizedCode(e){return safeCodes.has(e?.code)?e.code:"NI21_INTERNAL_ERROR";}
export function parseArgs(args){
 if(args.length===1&&args[0]==="--preview")return {mode:"preview",probe:false};
 if(args[0]==="--audit"&&(args.length===1||args.length===2&&args[1]==="--probe-feeds"))return {mode:"audit",probe:args.length===2};
 fail("NI21_INVALID_ARGUMENT");
}
export function explicitFirm(value){try{return positiveFirmId(value)}catch{fail("NI21_EXPLICIT_FIRM_REQUIRED")}}
function feedConfig(){if(DEFAULT_FEEDS.length!==FEED_IDS.length||new Set(DEFAULT_FEEDS).size!==FEED_IDS.length)fail("NI21_PROBE_CONFIG_MISMATCH");return DEFAULT_FEEDS;}
export function previewReport(){return {...base,ok:true,mode:"preview",status:"read_only_monitor_plan_ready",database_connections:0,provider_requests:0,source_network_requests:0,live_inventory_performed:false,firm_required_for_audit:true,feed_probe_opt_in:true,configured_feed_ids:[...FEED_IDS],policy:POLICY};}
export function failureReport(e){return {...base,ok:false,status:"monitor_failed",exit_code:1,code:sanitizedCode(e),database_connections:null,provider_requests:null,source_network_requests:null,live_inventory_performed:null};}

export const SCHEMA_SQL=`/* NI21 schema */
WITH required(rel,col,typ) AS (VALUES
 ('public.political_signals','id','integer'),
 ('public.political_signals','firm_id','integer'),
 ('public.political_signals','signal_type','text'),
 ('public.political_signals','source','text'),
 ('public.political_signals','url','text'),
 ('public.political_signals','metadata','jsonb'),
 ('public.political_signals','observed_at','timestamp without time zone'),
 ('public.political_signals','created_at','timestamp without time zone'),
 ('public.firms','id','integer')
)
SELECT NOT EXISTS(
 SELECT 1 FROM required r WHERE NOT EXISTS(
  SELECT 1 FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid
  WHERE a.attrelid=to_regclass(r.rel) AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped
  AND a.attname=r.col AND format_type(a.atttypid,a.atttypmod)=r.typ
 )) AS valid`;

export const INVENTORY_SQL=`/* NI21 inventory */
WITH scoped AS MATERIALIZED (
 SELECT signal_type, NULLIF(btrim(source),'') AS source_group,
 NULLIF(btrim(url),'') AS exact_url, metadata, observed_at, created_at,
 NULLIF(btrim(metadata->>'dedupe_key'),'') AS dkey,
 NULLIF(btrim(metadata->>'feed_url'),'') AS feed_tag,
 NULLIF(btrim(metadata->>'published_at'),'') AS published,
 (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') AS as_of
 FROM public.political_signals WHERE firm_id=$1
), keys AS (
 SELECT dkey, COUNT(*) AS n FROM scoped WHERE dkey IS NOT NULL
 AND jsonb_typeof(metadata->'dedupe_key')='string' GROUP BY dkey HAVING COUNT(*)>1
), urls AS (
 SELECT exact_url,COUNT(*) AS n FROM scoped WHERE signal_type='news' AND exact_url IS NOT NULL
 GROUP BY exact_url HAVING COUNT(*)>1
)
SELECT
 COUNT(*)::bigint AS total,
 COUNT(*) FILTER(WHERE signal_type='news')::bigint AS news,
 COUNT(*) FILTER(WHERE signal_type IS DISTINCT FROM 'news')::bigint AS non_news,
 COUNT(*) FILTER(WHERE lower(btrim(signal_type)) IN ('fec','fundraising'))::bigint AS fec_or_fundraising,
 (SELECT COUNT(*) FROM (SELECT DISTINCT source_group FROM scoped) AS s)::bigint AS source_groups,
 (SELECT COUNT(*) FROM (SELECT DISTINCT source_group FROM scoped WHERE signal_type='news') AS s)::bigint AS news_source_groups,
 COUNT(*) FILTER(WHERE source_group IS NULL)::bigint AS missing_source_label,
 COUNT(*) FILTER(WHERE signal_type='news' AND exact_url IS NULL)::bigint AS news_missing_link,
 COUNT(*) FILTER(WHERE signal_type='news' AND published IS NULL)::bigint AS news_missing_publication_metadata,
 COUNT(*) FILTER(WHERE signal_type='news' AND (metadata->>'narrative_direction' IS NULL OR metadata->>'narrative_direction' NOT IN ('positive','negative','neutral')))::bigint AS news_unclassified,
 COUNT(*) FILTER(WHERE signal_type='news' AND dkey IS NULL)::bigint AS news_missing_key,
 COUNT(*) FILTER(WHERE metadata ? 'dedupe_key' AND jsonb_typeof(metadata->'dedupe_key') IS DISTINCT FROM 'string')::bigint AS non_string_keys,
 COUNT(*) FILTER(WHERE metadata->>'dedupe_key'<>btrim(metadata->>'dedupe_key'))::bigint AS whitespace_keys,
 COUNT(*) FILTER(WHERE octet_length(metadata->>'dedupe_key')>2048)::bigint AS oversized_keys,
 (SELECT COUNT(*) FROM keys)::bigint AS duplicate_key_groups,
 (SELECT COALESCE(SUM(n-1),0) FROM keys)::bigint AS duplicate_key_extra_rows,
 (SELECT COUNT(*) FROM urls)::bigint AS duplicate_news_url_groups,
 (SELECT COALESCE(SUM(n-1),0) FROM urls)::bigint AS duplicate_news_url_extra_rows,
 COUNT(*) FILTER(WHERE signal_type='news' AND feed_tag IS NULL)::bigint AS news_without_feed_tag,
 COUNT(*) FILTER(WHERE signal_type='news' AND feed_tag IS NOT NULL AND NOT (feed_tag=ANY($2::text[])))::bigint AS news_other_feed_tag,
 COUNT(*) FILTER(WHERE signal_type='news' AND feed_tag=ANY($2::text[]))::bigint AS news_approved_feed_tag,
 COUNT(*) FILTER(WHERE created_at IS NULL OR NOT isfinite(created_at))::bigint AS missing_or_invalid_recorded_time,
 COUNT(*) FILTER(WHERE isfinite(created_at) AND created_at>as_of)::bigint AS future_recorded_time,
 COUNT(*) FILTER(WHERE observed_at IS NULL OR NOT isfinite(observed_at))::bigint AS missing_or_invalid_observed_time,
 COUNT(*) FILTER(WHERE isfinite(observed_at) AND observed_at>as_of)::bigint AS future_observed_time,
 COUNT(*) FILTER(WHERE signal_type='news' AND isfinite(created_at) AND created_at BETWEEN as_of-INTERVAL '72 hours' AND as_of)::bigint AS news_recorded_72h,
 COUNT(*) FILTER(WHERE signal_type='news' AND isfinite(created_at) AND created_at BETWEEN as_of-INTERVAL '7 days' AND as_of)::bigint AS news_recorded_7d,
 COUNT(*) FILTER(WHERE lower(btrim(signal_type)) IN ('fec','fundraising') AND isfinite(created_at) AND created_at BETWEEN as_of-INTERVAL '7 days' AND as_of)::bigint AS fec_recorded_7d
FROM scoped`;

export const FEED_SQL=`/* NI21 feed inventory. All rows counted once, using the originally stored feed tag. */
WITH approved AS (SELECT feed,ordinality FROM unnest($2::text[]) WITH ORDINALITY AS a(feed,ordinality)),
 tagged AS (
  SELECT NULLIF(btrim(metadata->>'feed_url'),'') AS feed,created_at
  FROM public.political_signals WHERE firm_id=$1 AND signal_type='news'
 )
SELECT a.ordinality::int AS position, COUNT(t.feed)::bigint AS stored_records,
 COUNT(t.feed) FILTER(WHERE isfinite(t.created_at) AND t.created_at BETWEEN
 (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')-INTERVAL '72 hours' AND (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))::bigint AS recorded_72h
FROM approved a LEFT JOIN tagged t ON a.feed=t.feed
GROUP BY a.ordinality ORDER BY a.ordinality`;

const FIELDS=["total","news","non_news","fec_or_fundraising","source_groups","news_source_groups","missing_source_label","news_missing_link","news_missing_publication_metadata","news_unclassified","news_missing_key","non_string_keys","whitespace_keys","oversized_keys","duplicate_key_groups","duplicate_key_extra_rows","duplicate_news_url_groups","duplicate_news_url_extra_rows","news_without_feed_tag","news_other_feed_tag","news_approved_feed_tag","missing_or_invalid_recorded_time","future_recorded_time","missing_or_invalid_observed_time","future_observed_time","news_recorded_72h","news_recorded_7d","fec_recorded_7d"];
function count(value){
 if((typeof value!=="number"&&!(typeof value==="string"&&/^(0|[1-9]\d*)$/.test(value)))||!Number.isSafeInteger(Number(value))||Number(value)<0)fail("NI21_BAD_COUNTS");
 return Number(value);
}
function one(r){if(!Array.isArray(r?.rows)||r.rows.length!==1||!r.rows[0])fail("NI21_BAD_RESULT");return r.rows[0];}
export function validateInventory(raw){
 const s=Object.fromEntries(FIELDS.map(k=>[k,count(raw?.[k])]));
 if(FIELDS.some(k=>s[k]>s.total)||s.news+s.non_news!==s.total||s.fec_or_fundraising>s.non_news||
  s.news_without_feed_tag+s.news_other_feed_tag+s.news_approved_feed_tag!==s.news||
  [...FIELDS.filter(k=>k.startsWith("news_")),"duplicate_news_url_groups","duplicate_news_url_extra_rows"].some(k=>s[k]>s.news)||
  s.news_source_groups>s.source_groups||s.news_recorded_72h>s.news_recorded_7d||s.fec_recorded_7d>s.fec_or_fundraising||
  s.duplicate_key_groups>s.duplicate_key_extra_rows||s.duplicate_news_url_groups>s.duplicate_news_url_extra_rows||
  s.duplicate_key_groups+s.duplicate_key_extra_rows>s.total||s.duplicate_news_url_groups+s.duplicate_news_url_extra_rows>s.news||
  s.missing_or_invalid_recorded_time+s.future_recorded_time>s.total||s.missing_or_invalid_observed_time+s.future_observed_time>s.total||
  (s.total>0)!==(s.source_groups>0)||(s.news>0)!==(s.news_source_groups>0))fail("NI21_BAD_COUNTS");
 return s;
}
export function validateFeeds(rows,s){
 if(!Array.isArray(rows)||rows.length!==FEED_IDS.length)fail("NI21_BAD_FEED_COUNTS");
 const feeds=rows.map((r,i)=>{
  if(r?.position!==i+1)fail("NI21_BAD_FEED_COUNTS");
  const stored_records=count(r.stored_records),recorded_72h=count(r.recorded_72h);
  if(recorded_72h>stored_records)fail("NI21_BAD_FEED_COUNTS");
  return {feed_id:FEED_IDS[i],stored_records,recorded_72h};
 });
 if(feeds.reduce((n,r)=>n+r.stored_records,0)!==s.news_approved_feed_tag||feeds.reduce((n,r)=>n+r.recorded_72h,0)>s.news_recorded_72h)fail("NI21_BAD_FEED_COUNTS");
 return feeds;
}
export async function readInventory(pool,firmValue){
 const firm=explicitFirm(firmValue),feeds=feedConfig();
 let c,begun=false,discard=false;
 try{
  c=await pool.connect();
  await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");begun=true;
  await c.query("SET LOCAL statement_timeout='15s'");
  await c.query("SET LOCAL lock_timeout='2s'");
  await c.query("SET LOCAL row_security=off");
  await c.query("SET LOCAL TIME ZONE 'UTC'");
  await c.query("SET LOCAL search_path=pg_catalog,public");
  const tx=one(await c.query("SELECT current_setting('transaction_read_only') AS read_only, current_setting('transaction_isolation') AS isolation, current_setting('TimeZone') AS timezone, current_setting('row_security') AS row_security"));
  if(tx.read_only!=="on"||tx.isolation!=="repeatable read"||tx.timezone!=="UTC"||tx.row_security!=="off")fail("NI21_NOT_READ_ONLY");
  if(one(await c.query(SCHEMA_SQL)).valid!==true)fail("NI21_SCHEMA_MISMATCH");
  try{await assertFirmExists(c,firm)}catch(e){if(e?.code==="NI12_FIRM_NOT_FOUND")fail("NI21_FIRM_NOT_FOUND");throw e;}
  const indexValid=await checkIndex(c);
  const inventory=validateInventory(one(await c.query(INVENTORY_SQL,[firm,feeds])));
  const feedInventory=validateFeeds((await c.query(FEED_SQL,[firm,feeds])).rows,inventory);
  try{await c.query("ROLLBACK");begun=false;}catch{discard=true;fail("NI21_ROLLBACK_FAILED");}
  return {inventory,feedInventory,indexValid};
 }catch(e){throw error(safeCodes.has(e?.code)?e.code:"NI21_DB_READ_FAILED");}
 finally{
  if(begun)try{await c.query("ROLLBACK")}catch{discard=true;}
  if(c)c.release(discard);
 }
}

const httpStatus=n=>Number.isInteger(n)&&n>=100&&n<=599?n:null;
export async function probeFeeds(fetchFeed,now=Date.now()){
 if(typeof fetchFeed!=="function"||!Number.isFinite(now))fail("NI21_PROBE_CONFIG_MISMATCH");
 const outcomes=[];
 for(const [i,feed] of feedConfig().entries()){
  const row={feed_id:FEED_IDS[i],status:"request_failed",http_status:null,sampled_items:0,usable_link_title_items:0,dated_items:0,latest_sample_age_hours:null};
  outcomes.push(row);
  let response;
  try{response=await fetchFeed(feed,{...RSS_REQUEST_OPTIONS,signal:AbortSignal.timeout(POLICY.probe_timeout_ms),validateStatus:()=>true});}
  catch(e){row.http_status=httpStatus(e?.response?.status);row.status=row.http_status===429?"rate_limited":row.http_status?"http_failed":["ECONNABORTED","ETIMEDOUT","ERR_CANCELED"].includes(e?.code)?"timeout":"request_failed";continue;}
  row.http_status=httpStatus(response?.status);
  if(row.http_status!==200){row.status=row.http_status===429?"rate_limited":"http_failed";continue;}
  let items;
  try{items=readFeed(response.data,POLICY.probe_item_limit);}catch{row.status="rss_rejected";continue;}
  row.sampled_items=items.length;
  if(!items.length){row.status="empty_feed";continue;}
  const usable=items.filter(x=>safeArticleUrl(x.url)&&x.title&&x.title.length<=2000&&Buffer.byteLength("news:"+x.url,"utf8")<=2048);
  row.usable_link_title_items=usable.length;
  const dates=usable.filter(x=>/(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC)$/i.test(x.published_at)).map(x=>Date.parse(x.published_at)).filter(t=>Number.isFinite(t)&&t<=now);
  row.dated_items=dates.length;
  if(dates.length)row.latest_sample_age_hours=Math.floor((now-Math.max(...dates))/3600000);
  row.status=!usable.length?"no_usable_items":!dates.length?"date_unavailable":now-Math.max(...dates)>POLICY.probe_freshness_hours*3600000?"stale_sample":"recent_sample";
 }
 return outcomes;
}
const providerFailures=new Set(["request_failed","timeout","rate_limited","http_failed","rss_rejected"]);
export function buildReport(snapshot,probes=null){
 const {inventory:s,feedInventory,indexValid}=snapshot,alerts=[];
 const alert=(severity,code,extra={})=>alerts.push({severity,code,...extra});
 if(!indexValid)alert("critical","DEDUPE_INDEX_MISSING_OR_INVALID");
 for(const k of ["duplicate_key_extra_rows","non_string_keys","whitespace_keys","oversized_keys"])if(s[k])alert("critical",k.toUpperCase(),{count:s[k]});
 for(const k of ["duplicate_news_url_extra_rows","missing_source_label","news_missing_link","news_missing_publication_metadata","news_unclassified","news_missing_key","news_without_feed_tag","news_other_feed_tag","missing_or_invalid_recorded_time","future_recorded_time","missing_or_invalid_observed_time","future_observed_time"])if(s[k])alert("warning",k.toUpperCase(),{count:s[k]});
 if(!s.total)alert("warning","NO_STORED_SIGNALS");
 if(!s.news)alert("warning","NO_STORED_NEWS");
 else if(!s.news_recorded_72h)alert("warning","NO_NEWS_RECORDED_WITHIN_72H");
 for(const feed of feedInventory)if(!feed.recorded_72h)alert("warning","NO_RECENT_STORED_FEED_RECORDS",{feed_id:feed.feed_id});
 if(probes!==null){
  if(probes.every(p=>providerFailures.has(p.status)))alert("critical","ALL_RSS_PROBES_FAILED");
  for(const p of probes)if(p.status!=="recent_sample")alert("warning","RSS_"+p.status.toUpperCase(),{feed_id:p.feed_id});
 }
 const critical=alerts.some(a=>a.severity==="critical"),status=critical?"critical":alerts.length?"warning":"healthy";
 return {...base,ok:true,healthy:status==="healthy",status,exit_code:critical?2:0,mode:"read_only_monitor",generated_at:new Date().toISOString(),
  database_connections:1,read_only_transaction_confirmed:true,live_inventory_performed:true,scope:"explicit_authorized_firm_aggregate_only",
  provider_requests:probes?.length??0,source_network_requests:probes?.length??0,source_probe_performed:probes!==null,
  index:{name:INDEX_NAME,verified:indexValid},policy:POLICY,inventory:s,feed_inventory:feedInventory,
  feed_probes:probes,alerts,interpretation:{
   recorded_time:"Stored UTC-calendar creation timestamp; no recent new records does not prove failed ingestion.",
   feed_inventory:"Original stored feed tag only. Shared URLs may be deduplicated across feeds; missing tags do not prove an outage.",
   publication_metadata:"Presence only; legacy publication values not independently validated. Probe checks only the bounded RSS sample.",
   source_probe:"Current request and importer parser compatibility only; not ingestion success, independent publisher verification, or historical uptime.",
   fec_freshness:"Stored candidate observations, not verified fundraising totals or FEC import run status."
  }};
}
