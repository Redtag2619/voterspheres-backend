import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {PAGE_FIELDS,OPTIMIZED_SQL,REFERENCE_SQL,parseDonorNetworkQuery,selectDonorNetworkSql,partitionDonorRows,serializeNetwork,readDonorNetwork} from "../services/donorNetworkReadSR1332B.mjs";
import {parseAuditArgs,compareParity,verifyDonorSchema,auditOnClient} from "../scripts/benchmarkDonorNetworkSR1332B.mjs";
const read=p=>fs.readFileSync(new URL("../"+p,import.meta.url),"utf8");
const fixture=(kind,values={})=>({row_kind:kind,...Object.fromEntries(PAGE_FIELDS.map(f=>[f,null])),total_donors:null,total_amount:null,donor_count:null,...values});
const page=fixture("page",{id:-10,amount:"1234.56",state:"AL",committee_id:"C00000001",committee_name:"Fixture committee",donor_name:"Fixture donor",contribution_count:1,source_updated_at:new Date("2026-12-01T00:00:00Z")});
const summary=fixture("summary",{total_donors:1,total_amount:"1234.56"});
const state=fixture("state",{state:"AL",total_amount:"1234.56",donor_count:1});
const committee=fixture("committee",{committee_id:"C00000001",committee_name:"Fixture committee",total_amount:"1234.56",donor_count:1});
const rows=[committee,page,state,summary];
const scope={cycle:"2026",state:"AL",candidate_id:"S6AL00476",search:"test%_",limit:"250"};
const empty=[fixture("summary",{total_donors:0,total_amount:"0"})];
function makePool({output=rows,errorSql=null,errorCode="XX000",readOnly="on"}={}){
 const queries=[],releases=[];
 const client={query:async(sql,params)=>{
  queries.push({sql,params});
  if(sql===errorSql)throw Object.assign(Error("sensitive database error"),{code:errorCode});
  if(sql==="SHOW transaction_read_only")return {rows:[{transaction_read_only:readOnly}]};
  if([OPTIMIZED_SQL,REFERENCE_SQL].includes(sql))return {rows:output};
  if(/SELECT c.scope_key,c.committees/.test(sql))return {rows:[]};
  return {rows:[]};
 },release:destroy=>releases.push(destroy)};
 return {pool:{connect:async()=>client},queries,releases};
}
test("scope preserves legacy cycle bounds, exact state/candidate and literal bound ILIKE patterns; limit bounded",()=>{
 assert.deepEqual(parseDonorNetworkQuery(scope).params,["AL","test%_","S6AL00476",2026,250]);
 assert.deepEqual(parseDonorNetworkQuery({cycle:"2030",limit:10000,workspace_id:7}).params,["","","",2030,500]);
 assert.equal(parseDonorNetworkQuery({cycle:"2020",limit:-1}).limit,1);
 for(const invalid of [{cycle:"2027"},{state:["AL"]},{search:{q:"test"}},{candidate_id:"\0"},{limit:"1.5"},{limit:"Infinity"},{search:"x".repeat(501)}])
  assert.throws(()=>parseDonorNetworkQuery(invalid),{statusCode:400});
 assert.throws(()=>selectDonorNetworkSql("unknown"),{code:"INVALID_DONOR_NETWORK_MODE"});
});
test("optimized filter uses typed payload cycle, exact fields, wins across all original committee/cycle candidates and preserves checkpoint multiplicity",()=>{
 assert.match(OPTIMIZED_SQL,/matching AS MATERIALIZED/);
 assert.match(OPTIMIZED_SQL,/jsonb_to_record\(d.payload\) AS p\(/);
 assert.match(OPTIMIZED_SQL,/p\.cycle = \$4/);
 assert.match(OPTIMIZED_SQL,/p\.committee_id,p\.committee_name/);
 assert.match(OPTIMIZED_SQL,/LEFT JOIN public.money_import_scans s ON s.id=c.published_scan_id/);
 assert.match(OPTIMIZED_SQL,/BOOL_OR\(c.scan_cycle=c.cycle\) AS same_cycle_witness/);
 assert.match(OPTIMIZED_SQL,/GROUP BY c.cycle,m.scope_committee_id/);
 assert.match(OPTIMIZED_SQL,/CASE WHEN k.same_cycle_witness THEN TRUE ELSE EXISTS \(/);
 assert.match(OPTIMIZED_SQL,/SELECT 1 FROM public.money_import_scans s\s+JOIN public.money_donor_snapshots d\s+ON d.scan_id=s.id AND d.committee_id=k.committee_id\s+WHERE s.cycle=k.cycle\s+\) END/);
 assert.doesNotMatch(OPTIMIZED_SQL,/FROM potential_keys k JOIN public.money_import_scans/);
 assert.match(OPTIMIZED_SQL,/public.money_published_scan\('donors',cycle,committee_id\)/);
 assert.match(OPTIMIZED_SQL,/JOIN winners w ON w.scan_id=m.scan_id AND w.committee_id=m.scope_committee_id\s+JOIN publications c ON c.published_scan_id=m.scan_id/);
 assert.match(OPTIMIZED_SQL,/d.source IS DISTINCT FROM 'fec_schedule_a' OR NOT EXISTS/);
 assert.match(OPTIMIZED_SQL,/c.lane='donors' AND c.cycle=d.cycle/);
 assert.doesNotMatch(OPTIMIZED_SQL,/FROM public.donors_read\b/);
 assert.match(REFERENCE_SQL,/FROM public.donors_read d/);
 for(const sql of [OPTIMIZED_SQL,REFERENCE_SQL]){
  assert.match(sql,/ORDER BY amount DESC NULLS FIRST,id DESC NULLS LAST,source_updated_at DESC NULLS LAST LIMIT \$5/);
  assert.match(sql,/FROM matched GROUP BY state ORDER BY total_amount DESC,state ASC NULLS LAST LIMIT 50/);
  assert.match(sql,/FROM matched GROUP BY committee_id,committee_name/);
  assert.match(sql,/LIMIT 25/);
  assert.match(sql,/COALESCE\(SUM\(amount\),0\)::numeric/);
  assert.doesNotMatch(sql,/\b(?:INSERT INTO|UPDATE public\.|DELETE FROM|CREATE TABLE|ALTER TABLE|DROP TABLE)\b/);
 }
});
// Independent in-memory relational model of the candidate-key universe and
// conditional witness rule. This verifies the reasoning about discordant
// checkpoint/scan/payload years and multiplicity; PostgreSQL parity remains
// mandatory because this model does not execute SQL.
function keyModel(scans, snapshots, checkpoints) {
 const byId=new Map(scans.map(s=>[s.id,s]));
 const published=checkpoints.filter(c=>c.scan!==null);
 const matching=snapshots.filter(d=>d.state==="AL"&&d.payloadCycle===2026&&
  published.some(c=>c.lane==="donors"&&c.scan===d.scan));
 const key=(cycle,committee)=>JSON.stringify([cycle,committee]);
 const universe=new Set(snapshots.flatMap(d=>byId.has(d.scan)&&d.committee!==null?
  [key(byId.get(d.scan).cycle,d.committee)]:[]));
 const candidates=new Map();
 for(const d of matching)for(const c of published){
  if(c.lane!=="donors"||c.scan!==d.scan||d.committee===null)continue;
  const k=key(c.cycle,d.committee);
  candidates.set(k,Boolean(candidates.get(k))||byId.get(d.scan)?.cycle===c.cycle);
 }
 const legacyKeys=[...universe].sort();
 const r1Keys=[...candidates.keys()].filter(k=>universe.has(k)).sort();
 const fallbackKeys=[];
 const r2Keys=[...candidates.keys()].filter(k=>{
  if(candidates.get(k))return true;
  fallbackKeys.push(k);
  return universe.has(k);
 }).sort();
 // Model the canonical winner and the view's final join to *all* referencing
 // checkpoint rows (including non-donor references) without deduplication.
 const visible=keys=>keys.flatMap(k=>{
  const [cycle,committee]=JSON.parse(k);
  const winner=published.filter(c=>c.lane==="donors"&&c.cycle===cycle&&byId.has(c.scan)&&
   (c.scope==="national"||c.committees.includes(committee))).sort((a,b)=>
    byId.get(b.scan).cutoff-byId.get(a.scan).cutoff||b.at-a.at||a.scope.localeCompare(b.scope))[0];
  if(!winner)return [];
  return matching.filter(d=>d.committee===committee&&d.scan===winner.scan).flatMap(d=>
   published.filter(c=>c.scan===d.scan).map(c=>[d.id,c.at,d.amount]));
 }).map(JSON.stringify).sort();
 return {r1Keys,r2Keys,fallbackKeys,original:visible(legacyKeys),r1:visible(r1Keys),r2:visible(r2Keys)};
}
test("same-cycle witness avoids universe search; cross-cycle key with only unpublished witness is retained and absent key excluded",()=>{
 const scans=[{id:"A",cycle:2026,cutoff:1},{id:"B",cycle:2028,cutoff:3},{id:"U",cycle:2026,cutoff:2}];
 const snapshots=[
  {id:1,scan:"A",committee:"same",state:"AL",payloadCycle:2026,amount:"10"},
  {id:2,scan:"B",committee:"cross",state:"AL",payloadCycle:2026,amount:"20"},
  {id:3,scan:"B",committee:"absent",state:"AL",payloadCycle:2026,amount:"30"},
  {id:4,scan:"U",committee:"cross",state:"NY",payloadCycle:2030,amount:"40"},
  {id:5,scan:"B",committee:"unused",state:"AL",payloadCycle:2028,amount:"50"}
 ];
 const checkpoints=[
  {lane:"donors",scan:"A",cycle:2026,scope:"A",committees:["same"],at:1},
  {lane:"donors",scan:"B",cycle:2026,scope:"B",committees:["cross","absent"],at:2},
  {lane:"vendors",scan:"B",cycle:2030,scope:"national",committees:[],at:3}
 ];
 const result=keyModel(scans,snapshots,checkpoints);
 assert.deepEqual(result.r2Keys,result.r1Keys);
 assert.deepEqual(result.fallbackKeys.sort(),['[2026,"absent"]','[2026,"cross"]']);
 assert.deepEqual(result.r2Keys,['[2026,"cross"]','[2026,"same"]']);
 assert.deepEqual(result.r2,result.original);
 assert.deepEqual(result.r2,['[1,1,"10"]','[2,2,"20"]','[2,3,"20"]']);
 // Same scan published in two cycles: each distinct winning cycle and each
 // checkpoint reference contributes exactly as the reference view does.
 const additional={lane:"donors",scan:"B",cycle:2028,scope:"national",committees:[],at:4};
 const mixed=keyModel(scans,snapshots,[...checkpoints,additional]);
 assert.deepEqual(mixed.r2,mixed.original);
 assert.deepEqual(mixed.r2,mixed.r1);
 assert.equal(mixed.r2.filter(r=>r.startsWith("[2,")).length,6);
});
test("conditional key model equals full-universe key intersection over varied scopes and payload years",()=>{
 let seed=1332;
 const rnd=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
 for(let trial=0;trial<200;trial++){
  const cycles=[2026,2028,2030],committees=["A","B","C","D"];
  const scans=Array.from({length:6},(_,i)=>({id:String(i),cycle:cycles[rnd(3)],cutoff:i}));
  const snapshots=Array.from({length:40},(_,i)=>({id:i,scan:String(rnd(6)),committee:committees[rnd(4)],
   state:rnd(3)?"AL":"NY",payloadCycle:cycles[rnd(3)],amount:String(rnd(100))}));
  const checkpoints=Array.from({length:8},(_,i)=>({lane:rnd(3)?"donors":"vendors",scan:rnd(8)?String(rnd(6)):null,
   cycle:cycles[rnd(3)],scope:rnd(2)?"national":"scope"+i,committees:[committees[rnd(4)]],at:i}));
  const result=keyModel(scans,snapshots,checkpoints);
  assert.deepEqual(result.r2Keys,result.r1Keys);
  assert.deepEqual(result.r2,result.r1);
  assert.deepEqual(result.r2,result.original);
 }
});
test("only page keys hydrate full snapshot records; monetary totals before limit and typed output retained",()=>{
 const i=OPTIMIZED_SQL.indexOf("page_keys AS MATERIALIZED");
 assert.ok(i>0);assert.match(OPTIMIZED_SQL.slice(i),/JOIN public.money_donor_snapshots d ON d.row_id=k.snapshot_row_id/);
 assert.match(OPTIMIZED_SQL.slice(i),/d.payload \|\| jsonb_build_object\('id',-d.row_id,'amount',d.amount,'contribution_count',d.contributions/);
 const result=partitionDonorRows(rows,250);
 assert.equal(result.summary.total_amount,"1234.56");
 const body=serializeNetwork(result,{scopes:[]},2026);
 assert.deepEqual(Object.keys(body.results[0]),PAGE_FIELDS);
 assert.equal(body.results[0].amount,1234.56);assert.equal(body.results[0].source_updated_at,page.source_updated_at);
 assert.equal(body.summary.total_donors,1);assert.equal(body._demo,false);
});
test("empty legitimate response distinct from timeout and missing/duplicate summaries",()=>{
 assert.equal(partitionDonorRows(empty,250).summary.total_donors,0);
 for(const bad of [[],[summary,summary,page], [summary], [page,fixture("summary",{total_donors:0,total_amount:"0"})], [fixture("unknown")]])
  assert.throws(()=>partitionDonorRows(bad,250),{code:"DONOR_NETWORK_INVALID_RESULT"});
});
test("one directory statement and one coverage statement in same bounded verified read-only snapshot",async()=>{
 const f=makePool();const body=await readDonorNetwork(f.pool,scope);
 assert.equal(body.summary.total_donors,1);assert.equal(body.import_coverage.lane,"donors");
 assert.equal(f.queries.filter(q=>q.sql===OPTIMIZED_SQL).length,1);
 assert.deepEqual(f.queries.find(q=>q.sql===OPTIMIZED_SQL).params,parseDonorNetworkQuery(scope).params);
 assert.deepEqual(f.queries.find(q=>/SELECT c.scope_key,c.committees/.test(q.sql)).params,["donors",2026]);
 assert.equal(f.queries[0].sql,"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
 assert.ok(f.queries.some(q=>q.sql==="SET LOCAL statement_timeout = '5s'"));assert.equal(f.queries.at(-1).sql,"ROLLBACK");assert.deepEqual(f.releases,[false]);
 const legacy=makePool({output:empty});const response=await readDonorNetwork(legacy.pool,scope,{mode:"legacy"});
 assert.equal(response.summary.total_donors,0);assert.equal(legacy.queries.filter(q=>q.sql===REFERENCE_SQL).length,1);
});
test("read-only verification, SQL failure, lock timeout, rollback uncertainty never become empty success or fallback",async()=>{
 for(const f of [makePool({readOnly:"off"}),makePool({errorSql:OPTIMIZED_SQL}),makePool({errorSql:"ROLLBACK"})]){
  await assert.rejects(readDonorNetwork(f.pool,scope),{code:"DONOR_NETWORK_UNAVAILABLE"});
  assert.equal(f.queries.at(-1).sql,"ROLLBACK");assert.ok(!f.queries.some(q=>q.sql===REFERENCE_SQL));
 }
 for(const code of ["57014","55P03"]){
  const f=makePool({errorSql:OPTIMIZED_SQL,errorCode:code});
  await assert.rejects(readDonorNetwork(f.pool,scope),{code:"DONOR_NETWORK_TIMEOUT"});assert.deepEqual(f.releases,[false]);
 }
 const invalid=makePool();await assert.rejects(readDonorNetwork(invalid.pool,{cycle:"2027"}),{statusCode:400});assert.equal(invalid.queries.length,0);
});
test("pool contention fails promptly and releases a late connection",async()=>{
 let give,releases=0;
 const pool={connect:()=>new Promise(resolve=>{give=resolve;})};
 await assert.rejects(readDonorNetwork(pool,scope,{leaseTimeoutMs:5}),{code:"DONOR_NETWORK_BUSY"});
 give({release:()=>releases++});await new Promise(resolve=>setImmediate(resolve));assert.equal(releases,1);
});
test("audit checks exact numeric text and multiplicity, including all top page fields",()=>{
 const a=partitionDonorRows(rows,250),b=partitionDonorRows(rows,250);
 assert.deepEqual(compareParity(a,b),{page:true,summary:true,state_breakdown:true,committee_breakdown:true});
 const decimal=partitionDonorRows([committee,page,state,{...summary,total_amount:"1234.56000000000000001"}],250);
 assert.equal(compareParity(a,decimal).summary,false);
 const changed=partitionDonorRows([committee,{...page,source_updated_at:new Date("2026-12-02")},state,summary],250);
 assert.equal(compareParity(a,changed).page,false);
});
const moneyMigration=read("db/managed-migrations/resumable_money_imports.sql");
const canonical=moneyMigration.match(/CREATE FUNCTION money_published_scan[\s\S]*?AS \$\$([\s\S]*?)\$\$;/)[1];
function catalogFixture({functionDrift=false,missing=false,referenceOutput=rows,referenceError=null,rollbackFailure=false}={}){
 const tableFields={
  donors:[...PAGE_FIELDS,"cycle","updated_at"],donors_read:[...PAGE_FIELDS,"cycle","updated_at"],
  money_donor_snapshots:["row_id","scan_id","committee_id","payload","amount","contributions"],
  money_import_scans:["id","lane","cycle","cutoff","status","pages","records","last_error","updated_at"],
  money_import_checkpoints:["lane","cycle","scope_key","committees","published_scan_id","active_scan_id","published_at","needs_scores"]
 };
 const types={id:"integer",cycle:"integer",amount:"numeric",row_id:"integer",scan_id:"uuid",payload:"jsonb",contributions:"integer",published_scan_id:"uuid",active_scan_id:"uuid",published_at:"timestamp with time zone",committees:"jsonb"};
 const catalog=Object.entries(tableFields).flatMap(([relname,fields])=>fields.map(attname=>({relname,attname,format_type:relname==="money_import_scans"&&attname==="id"?"uuid":types[attname]||"text",relkind:relname==="donors_read"?"v":"r",visible:true,readable:true}))).filter(r=>!(missing&&r.relname==="donors"&&r.attname==="state"));
 const calls=[];
 const client={async query(sql,params){
  calls.push({sql,params});
  if(sql==="SHOW transaction_read_only")return {rows:[{transaction_read_only:"on"}]};
  if(sql.includes("pg_catalog.format_type"))return {rows:catalog};
  if(sql.includes("pg_catalog.pg_index"))return {rows:[{verified:true}]};
  if(sql.includes("pg_catalog.pg_proc"))return {rows:[{prosrc:functionDrift?"SELECT null":canonical,provolatile:"s",prosecdef:false,proconfig:null,lanname:"sql",returns_uuid:true}]};
  if(sql===OPTIMIZED_SQL)return {rows};
  if(sql===REFERENCE_SQL){if(referenceError)throw Object.assign(Error("private"),{code:referenceError});return {rows:referenceOutput};}
  if(sql==="ROLLBACK"&&rollbackFailure)throw Error("uncertain");
  return {rows:[]};
 }};
 return {client,calls};
}
test("audit validates schema and canonical publication function before queries, compares independent view in same transaction",async()=>{
 const f=catalogFixture();
 const result=await auditOnClient(f.client,parseDonorNetworkQuery(scope));
 assert.equal(result.ok,true);assert.equal(result.status,"parity_verified");assert.equal(result.schema.winner_definition_verified,true);
 assert.ok(f.calls.some(q=>q.sql.includes("pg_catalog.pg_index")&&JSON.stringify(q.params)===JSON.stringify(["money_import_scans","id"])));
 assert.equal(f.calls[0].sql,"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
 assert.ok(f.calls.findIndex(q=>q.sql===OPTIMIZED_SQL)<f.calls.findIndex(q=>q.sql===REFERENCE_SQL));assert.equal(f.calls.at(-1).sql,"ROLLBACK");
 assert.doesNotMatch(JSON.stringify(result),/Fixture donor|Fixture committee|1234\.56/);
 for(const options of [{functionDrift:true},{missing:true}]){
  const f=catalogFixture(options);const result=await auditOnClient(f.client,parseDonorNetworkQuery(scope));
  assert.equal(result.ok,false);assert.equal(result.status,"schema_review_required");assert.ok(!f.calls.some(q=>q.sql===OPTIMIZED_SQL));
 }
});
test("reference parity mismatch, audit timeout and rollback ambiguity block deployment",async()=>{
 const f=catalogFixture({referenceOutput:[committee,page,state,{...summary,total_amount:"999"}]});
 const r=await auditOnClient(f.client,parseDonorNetworkQuery(scope));assert.equal(r.status,"parity_failed");assert.equal(r.parity.summary,false);
 const timeout=catalogFixture({referenceError:"57014"});const stopped=await auditOnClient(timeout.client,parseDonorNetworkQuery(scope));
 assert.equal(stopped.ok,false);assert.equal(stopped.stage,"reference");assert.equal(stopped.code,"STATEMENT_TIMEOUT");assert.equal(timeout.calls.at(-1).sql,"ROLLBACK");
 await assert.rejects(auditOnClient(catalogFixture({rollbackFailure:true}).client,parseDonorNetworkQuery(scope)),{code:"SR1332B_ROLLBACK_FAILED"});
});
test("audit CLI explicit modes and scope, rejects mutation or invalid args before credentials/dependencies",()=>{
 assert.equal(parseAuditArgs(["--audit","--cycle=2026","--state=ALL"]).scope.state,"");
 const file=fileURLToPath(new URL("../scripts/benchmarkDonorNetworkSR1332B.mjs",import.meta.url));
 for(const [args,exit] of [[["--preview"],0],[["--apply"],1],[["--audit","--cycle=2026","--state=XX"],1],[["--audit"],1]]){
  const p=spawnSync(process.execPath,[file,...args],{encoding:"utf8"});assert.equal(p.status,exit,p.stderr);assert.equal(JSON.parse(p.stdout).database_connections,0);assert.equal(JSON.parse(p.stdout).release_revision,"R2");
 }
});
