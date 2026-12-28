import test from "node:test";
import assert from "node:assert/strict";
import { normalizePublicRankingQuery, readPowerRankingsDirectory, PUBLIC_RANKINGS_SQL } from "../services/publicPowerRankingsDirectory.mjs";

const id = n => `H6LA${String(n).padStart(5,"0")}`;
const row = (rank, candidate_id=id(rank), cycle=2026) => ({
  rank, candidate_id, election_year:cycle, source:"FEC", name:`Candidate ${rank}`,
  receipts:1000000-rank, cash_on_hand:50000, coverage_end_date:"2026-09-30"
});
const aggregate = (total, matches, results) => ({ rows:[{total_national:total,total_matches:matches,results}] });
test("strict bounded query, explicit cycle, allowed defaults and literal filters", () => {
  assert.deepEqual(normalizePublicRankingQuery({cycle:"2026"}), {cycle:2026,limit:50,offset:0,q:"",state:"",office:"",party:""});
  assert.deepEqual(normalizePublicRankingQuery({cycle:"2028",limit:"100",offset:"200",q:"  A%_  ",state:"la",office:"House",party:"Democratic"}),
    {cycle:2028,limit:100,offset:200,q:"A%_",state:"LA",office:"House",party:"Democratic"});
  for (const bad of [
    {}, {cycle:"2027"}, {cycle:["2026"]}, {cycle:"2026",limit:"0"}, {cycle:"2026",limit:"5000"},
    {cycle:"2026",limit:"25",offset:"1"}, {cycle:"2026",offset:"-50"}, {cycle:"2026",offset:"1000050"},
    {cycle:"2026",limit:["50"]}, {cycle:"2026",q:{name:"abc"}}, {cycle:"2026",q:"a".repeat(101)},
    {cycle:"2026",state:"LA OR 1=1"}, {cycle:"2026",state:["LA"]}, {cycle:"2026",workspace_id:"1"},
    {cycle:"2026",q:"line\nfeed"}, {cycle:"2026",offset:"1e3"}, {cycle:"2026",limit:"50.0"}
  ]) assert.throws(()=>normalizePublicRankingQuery(bad),{code:"INVALID_PUBLIC_RANKINGS_QUERY"});
});
test("invalid requests do not call read adapter", async()=>{
  let calls=0;
  await assert.rejects(readPowerRankingsDirectory({cycle:"2027"},async()=>{calls++;}),{code:"INVALID_PUBLIC_RANKINGS_QUERY"});
  assert.equal(calls,0);
});
test("page 1 and 2 can return more than legacy 50 with national positions", async()=>{
  for(const offset of [0,50,100]){
    const results=Array.from({length:50},(_,i)=>row(offset+i+1));
    let calls=0;
    const response=await readPowerRankingsDirectory({cycle:"2026",limit:"50",offset:String(offset)},async(sql,values)=>{
      calls++; assert.equal(sql,PUBLIC_RANKINGS_SQL); assert.deepEqual(values,[2026,50,offset,"","","",""]);
      return aggregate(219,219,results);
    });
    assert.equal(calls,1); assert.equal(response.total_national,219); assert.equal(response.total_matches,219);
    assert.equal(response.results[0].rank,offset+1);
  }
});
test("filter gaps preserve national positions and presidential IDs", async()=>{
  const response=await readPowerRankingsDirectory({cycle:"2026",q:"a%_",state:"la",office:"House",party:"DEM"},async(sql,values)=>{
    assert.deepEqual(values,[2026,50,0,"a%_","LA","House","DEM"]);
    assert(!sql.includes("a%_")); return aggregate(300,3,[row(7),row(53,"P80001571"),row(291)]);
  });
  assert.deepEqual(response.results.map(r=>r.rank),[7,53,291]); assert.equal(response.total_matches,3);
});
test("SQL binds all user inputs, ranks before filtering and paginates after counting",()=>{
  assert.match(PUBLIC_RANKINGS_SQL,/FROM fundraising_live\s+WHERE election_year = \$1/i);
  assert.match(PUBLIC_RANKINGS_SQL,/PARTITION BY UPPER\(BTRIM\(candidate_id\)\)/);
  assert.match(PUBLIC_RANKINGS_SQL,/national AS \([\s\S]*ROW_NUMBER\(\)[\s\S]*matched AS \([\s\S]*FROM national/);
  assert.match(PUBLIC_RANKINGS_SQL,/FROM matched ORDER BY rank ASC LIMIT \$2 OFFSET \$3/);
  assert.match(PUBLIC_RANKINGS_SQL,/COUNT\(\*\)::integer FROM national/);
  assert.match(PUBLIC_RANKINGS_SQL,/COUNT\(\*\)::integer FROM matched/);
  assert.doesNotMatch(PUBLIC_RANKINGS_SQL,/\b(?:INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE|source_payload|pac_contributions|firm_id)\b/i);
});
test("terminal, empty, and out-of-range pages retain real counts",async()=>{
  const end=await readPowerRankingsDirectory({cycle:"2026",offset:100},async()=>aggregate(102,102,[row(101),row(102)]));
  assert.equal(end.results.length,2);
  const empty=await readPowerRankingsDirectory({cycle:"2028"},async()=>aggregate(0,0,[]));
  assert.equal(empty.total_national,0);
  const out=await readPowerRankingsDirectory({cycle:"2026",offset:150},async()=>aggregate(102,102,[]));
  assert.equal(out.total_matches,102);assert.deepEqual(out.results,[]);
});
test("invalid count, duplicate identity, cross-cycle, and unsorted rows fail closed",async()=>{
  for(const result of [
    {rows:[]}, aggregate(5,6,[]), aggregate(6,2,[row(1)]), aggregate(3,2,[row(1),row(2,id(1))]),
    aggregate(3,1,[row(1,id(1),2028)]), aggregate(5,2,[row(2),row(1)]),
    aggregate(5,1,[{...row(1),source:"modeled"}]), aggregate(5,1,[row(1,"X6LA00001")])
  ]) await assert.rejects(readPowerRankingsDirectory({cycle:"2026"},async()=>result),/Incompatible/);
  await assert.rejects(readPowerRankingsDirectory({cycle:"2026"},async()=>{throw Error("read failure");}),/read failure/);
});
