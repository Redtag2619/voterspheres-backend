import test from "node:test";
import assert from "node:assert/strict";
import { buildVoteHubRequest, fetchVoteHubPage, requestVoteHubPolls, VOTEHUB_ENDPOINT, validateVoteHubPage } from "../services/votehubPollingTransport.service.mjs";
const sample = Object.freeze({id:"fixture-1",end_date:"2026-12-10",start_date:"2026-12-08",poll_type:"approval",answers:[{choice:"Approve",pct:50}]});
const sample2 = {...sample,id:"fixture-2"};
const good = {status:200,data:{items:[sample],total:1}};
const mock = (...responses) => {
  const calls=[];
  return {calls,async get(...args){calls.push(args);const v=responses.shift();if(v instanceof Error)throw v;return v;}};
};
const error = (status, headers={}) => Object.assign(new Error("DO NOT EXPOSE: secret token"), {response:{status,headers}});
test("new default, one bounded page, offset and documented start_date",()=>{
  const r=buildVoteHubRequest({fromDate:"2026-10-25",limit:500,pollType:"approval",subject:"Example",pollster:"Fixture"},{});
  assert.equal(r.endpoint,VOTEHUB_ENDPOINT);
  assert.deepEqual(r.config.params,{poll_type:"approval",subject:"Example",pollster:"Fixture",start_date:"2026-10-25",limit:500,offset:0});
  assert.equal(r.config.maxRedirects,0);
  assert.equal(r.config.headers["X-API-Key"],undefined);
});
test("legacy endpoint overrides resolve to documented endpoint; arbitrary hosts rejected",()=>{
  for(const url of ["https://api.votehub.com/polls","https://api.votehub.com/polls/","https://polling.votehub.com/polls/"])
    assert.equal(buildVoteHubRequest({}, {VOTEHUB_POLLING_API_URL:url}).endpoint,VOTEHUB_ENDPOINT);
  for(const url of ["https://evil.example/polls","http://polling.votehub.com/polls","https://polling.votehub.com/polls?secret=1","https://polling.votehub.com@evil.example/polls"])
    assert.throws(()=>buildVoteHubRequest({}, {VOTEHUB_POLLING_API_URL:url,VOTEHUB_API_KEY:"test-secret"}),/VOTEHUB_ENDPOINT_UNSUPPORTED/);
});
test("optional API key added only to fixed provider origin; user agent and timeout retained",()=>{
  const r=buildVoteHubRequest({pollType:"all"}, {VOTEHUB_API_KEY:"test-secret",VOTEHUB_USER_AGENT:"VoterSpheres",VOTEHUB_TIMEOUT_MS:"12345"});
  assert.equal(r.endpoint,VOTEHUB_ENDPOINT);
  assert.equal(r.config.headers["X-API-Key"],"test-secret");
  assert.equal(r.config.headers["User-Agent"],"VoterSpheres");
  assert.equal(r.config.timeout,12345);
  assert.equal(r.config.params.poll_type,undefined);
});
test("invalid calendar dates and limits stop before networking",()=>{
  for(const d of ["2026-02-30","2026-2-1","2026-12-10T01:00:00Z","garbage"])
    assert.throws(()=>buildVoteHubRequest({fromDate:d},{}),/VOTEHUB_START_DATE_INVALID/);
  for(const limit of [0,-1,501,1.5,NaN,Infinity,"bad"]) assert.throws(()=>buildVoteHubRequest({limit},{}),/VOTEHUB_LIMIT_OUT_OF_RANGE/);
});
test("documented page returns original poll object unchanged and exposes only aggregate transport metadata",async()=>{
  const http=mock(good);
  const page=await fetchVoteHubPage({fromDate:"2026-12-10",limit:1},{http,env:{}});
  assert.equal(page.items[0],sample);
  assert.equal(page.http_attempts,1);
  assert.equal(page.total,1);
  assert.equal(page.start_date,"2026-12-10");
  assert.equal(http.calls.length,1);
  assert.equal((await requestVoteHubPolls({limit:1},{http:mock(good),env:{}}))[0],sample);
});
test("one bounded page when total exceeds the requested limit",async()=>{
  const page=await fetchVoteHubPage({limit:1},{http:mock({status:200,data:{items:[sample],total:7616}}),env:{}});
  assert.equal(page.items.length,1);assert.equal(page.total,7616);
});
test("valid empty only when total zero",()=>{
  assert.deepEqual(validateVoteHubPage({items:[],total:0},{limit:500}),{items:[],total:0});
  assert.throws(()=>validateVoteHubPage({items:[],total:5},{limit:500}),/PAGE_LENGTH_MISMATCH/);
});
test("malformed or legacy response, count mismatch, duplicated IDs, missing IDs fail closed",()=>{
  for(const payload of [null,[],{polls:[sample]},{items:[sample],total:"1"},{items:[sample],total:-1},{items:[sample],total:2}])
    assert.throws(()=>validateVoteHubPage(payload,{limit:500}),/VOTEHUB_/);
  assert.throws(()=>validateVoteHubPage({items:[sample,sample],total:2},{limit:500}),/ID_MISSING_OR_DUPLICATED/);
  assert.throws(()=>validateVoteHubPage({items:[{...sample,id:null}],total:1},{limit:500}),/ID_MISSING_OR_DUPLICATED/);
  assert.throws(()=>validateVoteHubPage({items:[null],total:1},{limit:500}),/POLL_INVALID/);
});
test("date window is verified and no poll is silently dropped",()=>{
  for(const end_date of ["2026-10-24",null,"not-a-date"])
    assert.throws(()=>validateVoteHubPage({items:[{...sample,end_date}],total:1},{limit:500,start_date:"2026-10-25"}),/OUTSIDE_REQUESTED_WINDOW/);
  assert.equal(validateVoteHubPage({items:[sample,sample2],total:2},{limit:500,start_date:"2026-10-25"}).items.length,2);
});
test("410 and authentication errors never retry; no raw credentials in reported errors",async()=>{
  for(const status of [410,401,403,422]) {
    const http=mock(error(status));
    await assert.rejects(fetchVoteHubPage({}, {http,env:{},sleep:async()=>assert.fail("unexpected retry")}),e=>{
      assert.match(e.message,new RegExp("VOTEHUB_HTTP_"+status));assert.doesNotMatch(e.message,/secret/);return true;
    });assert.equal(http.calls.length,1);
  }
});
test("bounded retries and respects short Retry-After",async()=>{
  const http=mock(error(429,{"retry-after":"2"}),error(504),good);
  const delays=[];
  const page=await fetchVoteHubPage({limit:1},{http,env:{},sleep:async n=>delays.push(n)});
  assert.deepEqual(delays,[2000,2000]);assert.equal(page.http_attempts,3);assert.equal(http.calls.length,3);
});
test("exhausted or excessive Retry-After fails without masking",async()=>{
  const http=mock(error(503),error(503),error(503));
  await assert.rejects(fetchVoteHubPage({}, {http,env:{},sleep:async()=>{}}),/VOTEHUB_HTTP_503/);
  assert.equal(http.calls.length,3);
  const delayed=mock(error(429,{"retry-after":"90"}));
  await assert.rejects(fetchVoteHubPage({}, {http:delayed,env:{},sleep:async()=>assert.fail("long delay")}),/VOTEHUB_HTTP_429/);
  assert.equal(delayed.calls.length,1);
});
test("temporary reset retried, other transport failures fixed code",async()=>{
  const http=mock(Object.assign(new Error("secret"),{code:"ECONNRESET"}),good);
  const p=await fetchVoteHubPage({limit:1},{http,env:{},sleep:async()=>{}});
  assert.equal(p.http_attempts,2);
  await assert.rejects(fetchVoteHubPage({}, {http:mock(new Error("sensitive")),env:{}}),/VOTEHUB_REQUEST_FAILED/);
});
test("unexpected HTTP status and invalid 200 payload are not retried",async()=>{
  for(const [response,match] of [[{status:302},/UNEXPECTED_HTTP_STATUS/],[{status:200,data:{message:"invalid"}},/RESPONSE_INVALID/]]){
    const http=mock(response);
    await assert.rejects(fetchVoteHubPage({}, {http,env:{},sleep:async()=>assert.fail("retry")}),match);
    assert.equal(http.calls.length,1);
  }
});
