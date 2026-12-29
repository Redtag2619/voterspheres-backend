import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { normalizeQuery, buildDirectoryQueries, readSignalDirectory } from "../services/politicalSignalDirectory.mjs";
import { directoryCapabilities, createSignalDirectoryHandler } from "../services/politicalSignalDirectoryRoute.mjs";

const summary={total:705,news:705,non_news:0,fec_or_fundraising:0,critical:2,high:10,stored_url_count:703,missing_observed:1,positive:65,negative:10,neutral:628,unclassified:2};
const allSummary={...summary,total:1705,non_news:1000,fec_or_fundraising:1000};
const row=(id,extra={})=>({id,firm_id:2,title:"Headline",summary:"Text",source:"RSS",signal_type:"news",severity:"high",state:null,county:null,url:"https://example.org/a",observed_at:"2026-12-27T12:00:00",created_at:"2026-12-28T12:00:00",published_at:"2026-12-27T12:00:00Z",narrative_classification:"neutral",...extra});
function fixture({scope="news",matching=705,offset=300,limit=50,rows,override={},failAt,readonly="on",rollbackFails=false}={}){
 const calls=[], released=[];
 const total=scope==="all"?1705:705;
 const db={connect:async()=>({query:async(sql,params)=>{
 calls.push({sql,params});
 if(failAt&&sql.includes(failAt))throw Error("raw database details");
 if(sql==="ROLLBACK"&&rollbackFails)throw Error("rollback error");
 if(sql.includes("current_setting"))return {rows:[{read_only:readonly}]};
 if(sql.includes("NI13 inventory"))return {rows:[{...(scope==="all"?allSummary:summary),...override}]};
 if(sql.includes("NI13 coverage"))return {rows:[{source:"RSS",records:total,total_sources:1}]};
 if(sql.includes("NI13 filtered page"))return {rows:[{total_matching:matching,results:rows??Array.from({length:Math.min(limit,Math.max(0,matching-offset))},(_,i)=>row(matching-offset-i))}]};
 return {rows:[]};
 },release:discard=>released.push(discard)})};
 return {db,calls,released};
}
const query={limit:50,offset:300};
test("strict bounded query and calendar validation, tenant and unrecognized scope rejected",()=>{
 assert.deepEqual(normalizeQuery("news",{limit:"25",offset:"300",state:"la",direction:"neutral",from:"2024-02-29"}).state,"LA");
 for(const q of [{firm_id:2},{workspace_id:1},{limit:0},{limit:101},{offset:1000001},{limit:"1e2"},{limit:["50"]},{from:"2026-02-29"},{from:"2026-12-28",to:"2026-12-27"},{state:"ZZ"},{type:"fec"},{direction:"unknown"},{q:"a\n"}])assert.throws(()=>normalizeQuery("news",q));
 assert.throws(()=>normalizeQuery("all",{direction:"neutral"}));
});
test("SQL binds every input and isolates firm, scopes news, counts before paging",()=>{
 const sql=buildDirectoryQueries("news",2,{q:"x%' OR 1=1",source:"RSS",state:"LA",direction:"neutral",from:"2026-01-01",to:"2026-12-28",limit:25,offset:300});
 assert.ok(sql.inventory.includes("firm_id=$1 AND signal_type='news'"));assert.ok(sql.coverage.includes("firm_id=$1 AND signal_type='news'"));assert.ok(sql.page.includes("firm_id=$1 AND signal_type='news'"));
 assert.ok(!sql.page.includes("OR 1=1"));assert.deepEqual(sql.pageParams,[2,"x%' OR 1=1","RSS","LA","neutral","2026-01-01","2026-12-28",25,300]);
 assert.match(sql.page,/COUNT\(\*\)::int FROM matching/);assert.match(sql.page,/observed_at DESC NULLS LAST,created_at DESC NULLS LAST,id DESC/);
 assert.ok(!/\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/i.test(sql.page));
 assert.throws(()=>buildDirectoryQueries("news",null,{}));
});
test("full scope count independent of page beyond 250; read-only repeatable read and release",async()=>{
 const f=fixture();const data=await readSignalDirectory(f.db,{scope:"news",firmId:2,query});
 assert.equal(data.summary.total,705);assert.equal(data.pagination.total_matching,705);assert.equal(data.results.length,50);assert.ok(data.pagination.has_next);
 assert.equal(data.summary.unclassified,2);assert.equal(data.coverage.source_availability_rechecked,false);
 assert.equal(f.calls[0].sql,"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");assert.equal(f.calls.at(-1).sql,"ROLLBACK");assert.deepEqual(f.released,[false]);assert.ok(f.calls.slice(4,-1).every(c=>c.params[0]===2));
});
test("all scope retains non-news and does not disclose news-classification metadata",async()=>{
 const f=fixture({scope:"all",matching:1705,offset:300,limit:50});
 const data=await readSignalDirectory(f.db,{scope:"all",firmId:2,query});
 assert.equal(data.summary.total,1705);assert.equal(data.summary.fec_or_fundraising,1000);assert.ok(!("narrative_classification" in data.results[0]));
 assert.ok(!("firm_id" in data.results[0]));assert.ok(!("metadata" in data.results[0]));
});
test("filtered and out of range pages retain honest counts",async()=>{
 const f=fixture({matching:7,offset:300});const d=await readSignalDirectory(f.db,{scope:"news",firmId:2,query});assert.equal(d.pagination.total_matching,7);assert.equal(d.pagination.returned,0);assert.equal(d.pagination.has_next,false);assert.equal(d.pagination.has_previous,true);
});
test("untrusted links and unknown dates and labels do not become verified data",async()=>{
 const f=fixture({matching:1,offset:0,rows:[row(1,{url:"javascript:alert(1)",published_at:"2026-12-27",narrative_classification:"other",metadata:{private:true}})]});
 const d=await readSignalDirectory(f.db,{scope:"news",firmId:2,query:{limit:50,offset:0}});
 assert.equal(d.results[0].url,null);assert.equal(d.results[0].published_at,null);assert.equal(d.results[0].narrative_classification,"unclassified");assert.equal(d.results[0].observed_at,"2026-12-27 12:00:00");assert.ok(!("metadata" in d.results[0]));
});
test("wrong tenant, duplicate IDs, mismatched count or classification scope fail closed",async()=>{
 for(const f of [fixture({matching:301,rows:[row(1,{firm_id:3})]}),fixture({matching:302,rows:[row(1),row(1)]}),fixture({matching:301,rows:[]}),fixture({override:{total:704}}),fixture({matching:301,rows:[row(1,{signal_type:"fec"})]})]){
  await assert.rejects(readSignalDirectory(f.db,{scope:"news",firmId:2,query}));assert.equal(f.calls.at(-1).sql,"ROLLBACK");assert.deepEqual(f.released,[false]);
 }
});
test("invalid request never connects; not read-only or query failure rolls back and broken rollback discards connection",async()=>{
 await assert.rejects(readSignalDirectory({connect(){assert.fail("must not connect");}},{scope:"news",firmId:2,query:{firm_id:2}}));
 const f=fixture({readonly:"off"});await assert.rejects(readSignalDirectory(f.db,{scope:"news",firmId:2,query}));assert.equal(f.calls.length,5);assert.equal(f.calls.at(-1).sql,"ROLLBACK");
 const g=fixture({failAt:"NI13 inventory",rollbackFails:true});await assert.rejects(readSignalDirectory(g.db,{scope:"news",firmId:2,query}));assert.deepEqual(g.released,[true]);
});
test("separate entitlement capabilities, normal roles cannot import; missing entitlement stops before DB",async()=>{
 const req={user:{firm_id:2,role:"member"},entitlements:{entitlements:["narrative_intelligence"]},query:{}};
 assert.deepEqual(directoryCapabilities(req),{all_signals:false,news_narratives:true,narrative_workflows:false,manual_signal:false,import_news:false});
 assert.equal(directoryCapabilities({...req,user:{...req.user,role:"admin"}}).import_news,true);
 let result;const res={set(){},status(n){this.code=n;return this;},json(x){result=x;return x;}};
 await createSignalDirectoryHandler({connect(){assert.fail("must not connect");}},"all")(req,res);assert.equal(res.code,403);assert.equal(result.ok,false);
});
test("new routes require authentication and their original specific entitlement",()=>{
 const a=fs.readFileSync(new URL("../routes/livePoliticalSignals.routes.js",import.meta.url),"utf8"),n=fs.readFileSync(new URL("../routes/newsNarrative.routes.js",import.meta.url),"utf8");
 assert.match(a,/router\.get\("\/directory", requireAuth, requireEntitlement\("political_signals"\), createSignalDirectoryHandler\(pool, "all"\)\)/);
 assert.match(n,/router\.get\("\/directory", requireAuth, requireEntitlement\("narrative_intelligence"\), createSignalDirectoryHandler\(pool, "news"\)\)/);
});
