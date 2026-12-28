import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
 INDEX_NAME, INDEX_PREDICATE, ATOMIC_INSERT_SQL, indexMatches, positiveFirmId,
 boundedLimit, safeArticleUrl, manualMetadata, insertAtomically
} from "../services/politicalSignalIntegrity.mjs";
import { createNewsImporter, DEFAULT_FEEDS, selectedFeeds, readFeed, RSS_REQUEST_OPTIONS } from "../services/politicalSignalNewsCore.mjs";
import { createFecImporter, buildCandidateObservation, CANDIDATE_OBSERVATIONS_SQL } from "../services/politicalSignalFecObservations.mjs";
import { runIndexMigration } from "../services/politicalSignalIndexMigration.mjs";

const indexRow={valid:true,amname:"btree",first_key:"firm_id",second_key:"(metadata ->> 'dedupe_key'::text)",predicate:"((firm_id > 0) AND (jsonb_typeof((metadata -> 'dedupe_key'::text)) = 'string'::text) AND (btrim((metadata ->> 'dedupe_key'::text)) <> ''::text))"};
const source=path=>fs.readFileSync(new URL(`../${path}`,import.meta.url),"utf8");
const candidate={id:8,fec_candidate_id:"H6LA01000",name:"Example Candidate",state:"LA",election_year:2026,source_updated_at:"2026-01-01T00:00:00Z"};
function dbFake({firm=true,index=true,rows=[candidate],writeFail=false,readFail=false}={}){
 const seen=new Map(),queries=[];
 const db={async query(sql,args){
   queries.push({sql,args});
   if(sql.includes("FROM public.firms"))return {rows:firm?[{id:args[0]}]:[]};
   if(sql.includes("pg_get_indexdef"))return {rows:index?[indexRow]:[]};
   if(sql===CANDIDATE_OBSERVATIONS_SQL){if(readFail)throw new Error("unavailable");return {rows};}
   if(sql===ATOMIC_INSERT_SQL){
    if(writeFail)throw new Error("write failed");
    const metadata=JSON.parse(args[10]);
    const key=JSON.stringify([args[0],metadata.dedupe_key]);
    if(seen.has(key))return {rows:[]};
    seen.set(key,args);return {rows:[{id:seen.size}]};
   }
   throw new Error("unexpected query "+sql);
 }};
 return {db,seen,queries};
}
const rss=(link="https://example.com/a",title="Example news headline")=>`<rss version="2.0"><channel><title>Fixture</title><item><title>${title}</title><description>Public report in Louisiana.</description><link>${link}</link><source>Example News</source><pubDate>Thu, 01 Jan 2026 00:00:00 GMT</pubDate></item></channel></rss>`;
test("explicit firm IDs and strictly bounded integer limits",()=>{
 for(const value of [null,undefined,true,[],0,-1,2147483648,"1e2","1.5"," 3 "])assert.throws(()=>positiveFirmId(value));
 assert.equal(positiveFirmId("7"),7);assert.equal(boundedLimit(undefined,25,100),25);
 for(const value of [0,101,0.2,true,null,[],{}," 25","2e1"])assert.throws(()=>boundedLimit(value,25,100));
});
test("index validation recognizes PostgreSQL deparse but rejects broader or missing key scope",()=>{
 assert.equal(indexMatches(indexRow),true);
 for(const patch of [{valid:false},{predicate:"firm_id>0"},{second_key:"source"},{amname:"hash"},{first_key:"workspace_id"}])assert.equal(indexMatches({...indexRow,...patch}),false);
 assert.match(ATOMIC_INSERT_SQL,/ON CONFLICT \(firm_id, \(metadata->>'dedupe_key'\)\) WHERE/);
 assert.ok(ATOMIC_INSERT_SQL.includes(INDEX_PREDICATE));
 assert.match(ATOMIC_INSERT_SQL,/DO NOTHING\s+RETURNING id/);
 assert.doesNotMatch(ATOMIC_INSERT_SQL,/DO UPDATE/);
});
test("unsafe links and caller-owned ingestion metadata are refused",()=>{
 for(const url of ["javascript:alert(1)","data:text/html,foo","https://user:secret@example.com"," https://example.com","file:///etc/passwd"])assert.equal(safeArticleUrl(url),null);
 assert.equal(safeArticleUrl("https://example.com/a"),"https://example.com/a");
 assert.deepEqual(manualMetadata({note:"manual"}),{note:"manual"});
 for(const metadata of [{dedupe_key:"news:fake"},{narrative_direction:"positive"},[],{raw:{}},JSON.parse('{"__proto__":{}}')])assert.throws(()=>manualMetadata(metadata));
});
test("concurrent same-firm inserts are atomic; another firm can store same key",async()=>{
 const {db,seen,queries}=dbFake();
 const row=buildCandidateObservation(candidate);
 const out=await Promise.all(Array.from({length:12},()=>insertAtomically(db,7,row)));
 assert.equal(out.filter(Boolean).length,1);
 assert.equal(await insertAtomically(db,8,row),true);
 assert.equal(seen.size,2);
 assert.ok(queries.every(q=>q.sql===ATOMIC_INSERT_SQL));
});
test("unknown cycle or FEC identity withheld, presidential IDs supported",()=>{
 for(const row of [{...candidate,election_year:null},{...candidate,election_year:2025},{...candidate,fec_candidate_id:"unknown"}])assert.equal(buildCandidateObservation(row),null);
 assert.ok(buildCandidateObservation({...candidate,fec_candidate_id:"P80001571"}));
 const r=buildCandidateObservation(candidate);
 assert.equal(r.metadata.dedupe_key,"fec:H6LA01000:LA:2026:0");
 assert.equal(r.metadata.amount,null);assert.equal(r.metadata.amount_available,false);
 assert.equal(r.signal_type,"fec");assert.ok(!JSON.stringify(r).includes('"raw"'));
 assert.doesNotMatch(CANDIDATE_OBSERVATIONS_SQL,/SELECT \*|contact_email|phone|address_line/i);
});
test("FEC import fails closed for missing firm or migrated index",async()=>{
 for(const v of [{firm:false},{index:false}]){
  const f=dbFake(v);await assert.rejects(createFecImporter(f.db)({firmId:7}));
  assert.ok(!f.queries.some(q=>q.sql===CANDIDATE_OBSERVATIONS_SQL||q.sql===ATOMIC_INSERT_SQL));
 }
});
test("FEC importer preserves existing key and distinguishes withheld, unavailable and failed source",async()=>{
 const f=dbFake({rows:[candidate,{...candidate,election_year:null}]});
 const first=await createFecImporter(f.db)({firmId:7});
 assert.equal(first.inserted,1);assert.equal(first.withheld,1);
 const second=await createFecImporter(f.db)({firmId:7});assert.equal(second.skipped,1);
 const other=await createFecImporter(f.db)({firmId:8});assert.equal(other.inserted,1);
 const fail=await createFecImporter(dbFake({readFail:true}).db)({firmId:7});assert.equal(fail.ok,false);assert.equal(fail.status,"source_unavailable");
 const writeFail=await createFecImporter(dbFake({writeFail:true}).db)({firmId:7});assert.equal(writeFail.ok,false);assert.equal(writeFail.failed,1);
});
test("RSS allowlist is literal, duplicate/empty/custom targets fail before DB or network",async()=>{
 for(const value of [["https://example.com"],[],[DEFAULT_FEEDS[0],DEFAULT_FEEDS[0]],DEFAULT_FEEDS[0]])assert.throws(()=>selectedFeeds(value));
 const f=dbFake();let calls=0;
 await assert.rejects(createNewsImporter(f.db,async()=>{calls++;})({firmId:7,feeds:["https://example.com"]}));
 assert.equal(calls,0);assert.equal(f.queries.length,0);
 await assert.rejects(createNewsImporter(dbFake({index:false}).db,async()=>{calls++;})({firmId:7}));
 assert.equal(calls,0);
});
test("RSS policy bounds requests and rejects non-RSS, malformed, DTD or oversize payloads",()=>{
 assert.equal(RSS_REQUEST_OPTIONS.maxRedirects,0);assert.equal(RSS_REQUEST_OPTIONS.proxy,false);
 assert.ok(RSS_REQUEST_OPTIONS.timeout<=15000);assert.ok(RSS_REQUEST_OPTIONS.maxContentLength<=2097152);
 for(const body of ["<html>not RSS</html>","<rss><channel>","<!DOCTYPE rss>"+rss(),"a".repeat(2097153)])assert.throws(()=>readFeed(body,25));
 assert.equal(readFeed(rss(),25).length,1);
});
test("RSS importer scopes identical public article ID per firm and preserves old rows",async()=>{
 const f=dbFake(),requests=[];
 const ingest=createNewsImporter(f.db,async(url,options)=>{requests.push({url,options});return {data:rss()}});
 for(const tenant of [7,8]){
  const r=await ingest({firmId:tenant,feeds:[DEFAULT_FEEDS[0],DEFAULT_FEEDS[1]]});
  assert.equal(r.ok,true);assert.equal(r.inserted,1);assert.equal(r.skipped,1);
 }
 assert.equal(f.seen.size,2);
 assert.ok(requests.every(r=>DEFAULT_FEEDS.includes(r.url)&&r.options.maxRedirects===0));
 const row=[...f.seen.values()][0];
 assert.equal(JSON.parse(row[10]).dedupe_key,"news:https://example.com/a");
 assert.equal(row[5],"LA");
});
test("unsafe/missing article URL withheld; invalid date is not invented as publication date",async()=>{
 const f=dbFake();
 let run=createNewsImporter(f.db,async()=>({data:rss("javascript:alert(1)")}));
 const r=await run({firmId:7,feeds:[DEFAULT_FEEDS[0]]});assert.equal(r.withheld,1);assert.equal(r.inserted,0);
 run=createNewsImporter(f.db,async()=>({data:rss().replace("Thu, 01 Jan 2026 00:00:00 GMT","bad date")}));
 await run({firmId:7,feeds:[DEFAULT_FEEDS[0]]});
 assert.equal(JSON.parse([...f.seen.values()][0][10]).published_at,null);
});
test("all-source failure, partial failure, and empty feed report distinct truth",async()=>{
 let f=dbFake();
 let r=await createNewsImporter(f.db,async()=>{throw new Error("failed")})({firmId:7});
 assert.equal(r.ok,false);assert.equal(r.feeds_failed,4);assert.equal(r.inserted,0);
 f=dbFake();
 r=await createNewsImporter(f.db,async url=>{if(url===DEFAULT_FEEDS[0])throw Error("failure");return {data:rss()}})({firmId:7,feeds:[DEFAULT_FEEDS[0],DEFAULT_FEEDS[1]]});
 assert.equal(r.ok,false);assert.equal(r.status,"partial_failure");assert.equal(r.inserted,1);
 r=await createNewsImporter(dbFake().db,async()=>({data:"<rss><channel><title>Empty</title></channel></rss>"}))({firmId:7,feeds:[DEFAULT_FEEDS[0]]});
 assert.equal(r.status,"no_source_items");assert.equal(r.ok,true);
});
test("write failure halts further feeds and never claims completed ingestion",async()=>{
 let calls=0;const f=dbFake({writeFail:true});
 const r=await createNewsImporter(f.db,async()=>{calls++;return {data:rss()}})({firmId:7});
 assert.equal(r.ok,false);assert.equal(r.failed,1);assert.equal(r.feeds_not_attempted,3);assert.equal(calls,1);
});
test("captured routes preserve entitlements, trusted firm scope, role-gated ingestion and read-only dashboards",()=>{
 const news=source("routes/newsNarrative.routes.js"),all=source("routes/livePoliticalSignals.routes.js");
 assert.match(news,/router.post\("\/ingest",requireAuth,requireFirmAdministrator/);
 assert.match(all,/router.post\("\/ingest\/fec", requireAuth, requireFirmAdministrator/);
 assert.match(news,/req.user\?\.firm_id/);assert.match(all,/req.user\?\.firm_id/);
 for(const code of [news,all]){assert.doesNotMatch(code,/req\.body\??\.firm_id|CREATE TABLE|ALTER TABLE|CREATE INDEX/);}
 assert.match(all,/COUNT\(\*\) OVER\(\)::int AS ni12_total_available/);
 assert.match(all,/manualMetadata\(req.body\?\.metadata\)/);
 const gate=source("middleware/subscriptionEntitlement.middleware.js");
 assert.match(gate,/prefix: "\/political-signals", entitlement: "political_signals"/);
 assert.match(gate,/prefix: "\/news-narrative", entitlement: "narrative_intelligence"/);
});
test("narrative dashboard does not invent neutral classification; counts and safe URL are explicit",async()=>{
 const body=source("services/newsNarrativeIngestion.service.js").replace(/^import .*;$/gm,"").replace(/^export .*importNewsNarrativeSignals.*;$/m,"").replace(/export async function/,"async function");
 const c=vm.createContext({positiveFirmId,safeArticleUrl,pool:{async query(sql,args){assert.match(sql,/firm_id=\$1 AND signal_type='news'/);assert.deepEqual(Array.from(args),[7]);
 return {rows:[{id:1,metadata:{},url:"javascript:foo",ni12_total_available:705,signal_score:20},{id:2,metadata:{narrative_direction:"neutral"},url:"https://example.com",ni12_total_available:705,signal_score:40}]};}}});
 vm.runInContext(body+"\nglobalThis.dashboard=getNarrativeDashboard;",c);
 const r=await c.dashboard({firmId:7});assert.equal(r.summary.total_available,705);assert.equal(r.summary.total,2);
 assert.equal(r.summary.unclassified,1);assert.equal(r.summary.neutral,1);assert.equal(r.signals[0].narrative_classification,"unclassified");assert.equal(r.signals[0].url,null);
});
test("downstream joins are tenant-scoped, destructive script and timestamp refresh disabled",()=>{
 assert.match(source("services/narrativeRapidResponse.service.js"),/ps.id = r.political_signal_id AND ps.firm_id = r.firm_id/);
 assert.match(source("services/signalWorkspaceMatching.service.js"),/w.id = ps.workspace_id AND w.firm_id = ps.firm_id/);
 assert.doesNotMatch(source("services/launchAutomation.service.js"),/UPDATE political_signals/);
 assert.match(source("services/liveIntelligenceLayer.service.js"),/FROM public.political_signals WHERE firm_id=\$1/);
 const result=spawnSync(process.execPath,[fileURLToPath(new URL("../scripts/cleanupNewsNarrativeSignals.js",import.meta.url))],{encoding:"utf8"});
 assert.equal(result.status,1);assert.match(result.stderr,/NI12_DESTRUCTIVE_CLEANUP_RETIRED/);
});
test("jobs no longer select implicit firm or log success on failure",()=>{
 assert.match(source("scripts/importNewsNarrativeSignals.js"),/firmId:process.env.NEWS_SIGNAL_FIRM_ID/);
 assert.match(source("scripts/importPoliticalSignalsFromFec.js"),/firmId:process.env.FEC_SIGNAL_FIRM_ID/);
 for(const p of ["scripts/importNewsNarrativeSignals.js","scripts/importPoliticalSignalsFromFec.js"])assert.match(source(p),/if\(!result.ok\)process.exitCode=1/);
 assert.doesNotMatch(source("services/politicalSignalIngestion.service.js"),/ORDER BY id ASC LIMIT 1|CREATE TABLE|ALTER TABLE|CREATE INDEX|\|\| 1/);
});

const baseCounts={total_rows:1705,news_rows:705,non_news_rows:1000,invalid_firm_rows:0,non_string_keys:0,whitespace_keys:0,oversized_keys:0,keyed_rows:1703,duplicate_groups:0,extra_rows:0,content_fingerprint:"a".repeat(32)};
function migrationFake({installed=false,conflict=false,counts={},after=null,fail="",commitFail=false}={}){
 const calls=[],releases=[];let readOnly=true,exists=installed;
 const db={async connect(){return {async query(sql){
  calls.push(sql);
  if(fail&&sql.includes(fail))throw Object.assign(Error("private db detail"),{code:"55P03"});
  if(sql.startsWith("BEGIN")){readOnly=sql.endsWith("READ ONLY");return {rows:[]};}
  if(sql.includes("current_setting"))return {rows:[{read_only:readOnly?"on":"off"}]};
  if(sql.includes("ordinary_signal_table"))return{rows:[{signals_match:true,firms_match:true,ordinary_signal_table:true,metadata_jsonb:true,unique_firm_id:true,name_exists:exists}]};
  if(sql.includes("content_fingerprint"))return {rows:[{...baseCounts,...counts,...(exists&&after?after:{})}]};
  if(sql.includes("pg_get_indexdef"))return{rows:[conflict?{...indexRow,valid:false}:indexRow]};
  if(sql.startsWith("CREATE UNIQUE INDEX")){exists=true;return {rows:[]};}
  if(sql==="COMMIT"&&commitFail)throw Error("uncertain");
  return {rows:[]};
 },release(d){releases.push(d);}}}};
 return {db,calls,releases};
}
test("migration preview uses read-only transaction, no DDL, no permanent changes",async()=>{
 const f=migrationFake();const r=await runIndexMigration(f.db,{mode:"preview"});
 assert.equal(r.ok,true);assert.equal(r.status,"index_plan_ready");assert.equal(r.inventory.total_rows,1705);
 assert.ok(f.calls[0].endsWith("READ ONLY"));assert.equal(f.calls.at(-1),"ROLLBACK");assert.ok(!f.calls.some(q=>q.startsWith("CREATE UNIQUE INDEX")));
});
test("migration applies exact plan in single locked transaction and preserves fingerprint",async()=>{
 const p=await runIndexMigration(migrationFake().db,{mode:"preview"});
 const f=migrationFake();const r=await runIndexMigration(f.db,{mode:"apply",expectedPlan:p.plan_sha256});
 assert.equal(r.status,"index_committed_records_preserved");assert.equal(r.existing_records_preserved,true);
 assert.ok(f.calls.find(q=>q.startsWith("LOCK TABLE")));assert.ok(f.calls.find(q=>q.startsWith("CREATE UNIQUE INDEX "+INDEX_NAME)));assert.equal(f.calls.at(-1),"COMMIT");
});
test("modified baseline, duplicates and oversized keys block migration",async()=>{
 const p=await runIndexMigration(migrationFake().db,{mode:"preview"});
 for(const counts of [{content_fingerprint:"b".repeat(32)},{duplicate_groups:1,extra_rows:1},{oversized_keys:1}]){
  const f=migrationFake({counts});const r=await runIndexMigration(f.db,{mode:"apply",expectedPlan:p.plan_sha256});
  assert.equal(r.ok,false);assert.ok(!f.calls.some(q=>q.startsWith("CREATE UNIQUE INDEX")));assert.equal(f.calls.at(-1),"ROLLBACK");
 }
});
test("index conflict/record drift/lock timeout fail closed",async()=>{
 const p=await runIndexMigration(migrationFake().db,{mode:"preview"});
 for(const opts of [{installed:true,conflict:true},{after:{content_fingerprint:"b".repeat(32)}},{fail:"LOCK TABLE"}]){
  const f=migrationFake(opts);const r=await runIndexMigration(f.db,{mode:"apply",expectedPlan:p.plan_sha256});
  assert.equal(r.ok,false);assert.equal(f.calls.at(-1),"ROLLBACK");assert.ok(!JSON.stringify(r).includes("private db detail"));
 }
});
test("post-release verify read-only; commit failure reports uncertain outcome",async()=>{
 const f=migrationFake({installed:true});const v=await runIndexMigration(f.db,{mode:"verify"});assert.equal(v.status,"index_verified_read_only");assert.ok(f.calls[0].endsWith("READ ONLY"));
 const p=await runIndexMigration(migrationFake().db,{mode:"preview"});
 const failure=await runIndexMigration(migrationFake({commitFail:true}).db,{mode:"apply",expectedPlan:p.plan_sha256});assert.equal(failure.ok,false);assert.equal(failure.commit_outcome_uncertain,true);assert.equal(failure.schema_changes,null);
});
