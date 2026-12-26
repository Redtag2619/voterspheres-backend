import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';
import {createFecHttpClient} from '../services/fecHttpClient.js';
import {moneyRefreshDecision} from '../services/moneyStoragePolicy.js';

// Execute the reviewed production source, injecting only its external parser/catalog,
// calendar, store and provider dependencies. No real credentials, DB or fetch.
function loadSource(file,names,bindings){
 const url=new URL('../services/'+file,import.meta.url);
 const source=fs.readFileSync(url,'utf8').replace(/\r\n/g,'\n').replace(/^import .*;\s*$/gm,'')
  .replace(/\bexport (?=(?:async function|function|const)\b)/g,'')
  .replaceAll('import.meta.url',JSON.stringify(url.href));
 const ctx=vm.createContext({URL,Buffer,Date,...bindings});
 vm.runInContext(source+'\n;globalThis.__exports={'+names.join(',')+'};',ctx,{filename:file});
 return ctx.__exports;
}
const fixtureUrl='https://api.open.fec.gov/v1/schedules/schedule_b/?two_year_transaction_period=2026&api_key=synthetic-secret&last_index=711';
const plain=value=>JSON.parse(JSON.stringify(value));
const noIo=()=>assert.fail('unexpected external operation');
const protocol=loadSource('nationalVendorCollectionProtocol.js',['createNationalVendorRequest','nationalVendorOptions','NATIONAL_VENDOR_POLICY','fairVendorCycleOrder','fail'],{
 createFecHttpClient,parseFecMoneyJson:JSON.parse,
 classifyFecPeriodResponse:async response=>response.headers.get('x-fixture-period-unavailable')==='1'?{code:'FEC_PERIOD_NOT_AVAILABLE'}:null
});
const {createNationalVendorRequest,nationalVendorOptions,NATIONAL_VENDOR_POLICY,fairVendorCycleOrder,fail}=protocol;
const CLOCK=Date.parse('2026-12-24T22:41:28Z');
const scopeConfig=input=>({...input,key:'national'});
const importError=code=>Object.assign(new Error(code),{code});
const pageUrl=(scope,state,key)=>new URL('https://api.open.fec.gov/v1/schedules/schedule_b/?two_year_transaction_period='+scope.cycle+'&api_key='+key+'&last_index='+state.cursor.last_index+'&max_date='+state.cutoff);
const validatePage=(_scope,state,payload)=>({complete:payload.items===0,items:payload.items,cursor:{last_index:String(Number(state.cursor.last_index)+1)}});
const {resumeMoneyLane}=loadSource('resumableMoneyEngine.js',['resumeMoneyLane'],{scopeConfig,pageUrl,validatePage,importError,moneyRefreshDecision});
const refreshIntervals={vendors:24,donors:168,'political-money':24,noData:24,unavailable:24};
const {collectNationalVendorCycles}=loadSource('nationalVendorCollection.js',['collectNationalVendorCycles'],{
 fs,crypto,scopeConfig,MoneyCheckpointStore:noIo,resumeMoneyLane,moneyRefreshIntervals:()=>refreshIntervals,
 withMoneyImportLock:noIo,NATIONAL_VENDOR_POLICY,createNationalVendorRequest,fairVendorCycleOrder,fail
});
const response=(status=200,headers={},items=100)=>new Response(status===200?JSON.stringify({items}):'synthetic body with secret', {status,headers});
function transport(events,requests=8,random=()=>0.5){
 let clock=CLOCK;const fetches=[],sleeps=[],queue=[...events];
 const budget=createNationalVendorRequest({requests,now:()=>clock,random,sleep:async ms=>{sleeps.push(ms);clock+=ms;},fetchImpl:async(url,options)=>{
  fetches.push({url,options,at:clock-CLOCK});assert.ok(queue.length,'unexpected network attempt');
  const next=queue.shift();if(next instanceof Error)throw next;
  return typeof next==='number'?response(next):next;
 }});
 return {budget,fetches,sleeps,queue};
}
const positive=arr=>arr.filter(n=>n>0);
test('shared defaults still make up to four attempts with 1/2/4s backoff and no jitter',async()=>{
 let time=0,attempt=0;const delays=[];
 const get=createFecHttpClient({intervalMs:0,now:()=>time,sleep:async ms=>{time+=ms;delays.push(ms);},random:noIo,fetchImpl:async()=>response(++attempt===4?200:504)});
 assert.deepEqual(await get(fixtureUrl),{items:100});assert.equal(attempt,4);assert.deepEqual(positive(delays),[1000,2000,4000]);
});
test('national request recovers after two 504s, retrying the identical cursor with actual backoff',async()=>{
 const t=transport([504,504,200]);assert.deepEqual(await t.budget.request(fixtureUrl),{items:100});
 assert.equal(t.budget.used(),3);assert.equal(t.budget.remaining(),5);
 assert.deepEqual(t.fetches.map(f=>f.at),[0,4500,13000]);assert.ok(t.fetches.every(f=>f.url===fixtureUrl&&f.options.redirect==='error'&&f.options.method==='GET'));
});
test('fourth attempt can succeed with three bounded jittered backoffs',async()=>{
 const t=transport([504,504,504,200],8,()=>0.999);
 assert.deepEqual(await t.budget.request(fixtureUrl),{items:100});assert.deepEqual(positive(t.sleeps),[4999,8999,16999]);
});
test('repeated 504 is actionable after four attempts; no fifth attempt or credential leak',async()=>{
 const t=transport([504,504,504,504]);await assert.rejects(t.budget.request(fixtureUrl),error=>{
  assert.equal(error.code,'FEC_REQUEST_FAILED');assert.equal(error.providerStatus,504);assert.equal(error.attempts,4);assert.doesNotMatch(error.message,/synthetic-secret|synthetic body/);return true;
 });assert.equal(t.fetches.length,4);assert.equal(t.budget.remaining(),4);
});
test('hard budget covers retries across pages; ninth request cannot start',async()=>{
 const t=transport([504,504,504,200,504,504,504,200]);
 await t.budget.request(fixtureUrl);await t.budget.request(fixtureUrl.replace('711','712'));
 await assert.rejects(t.budget.request(fixtureUrl),{code:'VENDOR_REQUEST_BUDGET_EXHAUSTED'});
 assert.equal(t.budget.used(),8);assert.equal(t.fetches.length,8);assert.equal(t.budget.remaining(),0);
});
test('last allowed failed attempt remains 504 rather than a neutral budget pause',async()=>{
 const t=transport([504,504],2);
 await assert.rejects(t.budget.request(fixtureUrl),error=>{
  assert.equal(error.code,'FEC_REQUEST_FAILED');assert.equal(error.providerStatus,504);assert.equal(error.attempts,2);assert.equal(error.retryStopReason,'request_budget');return true;
 });
 assert.equal(t.budget.remaining(),0);assert.deepEqual(positive(t.sleeps),[4500]);
});
test('a single-request budget cannot mask a rate limit error',async()=>{
 const t=transport([429],1);await assert.rejects(t.budget.request(fixtureUrl),{code:'FEC_RATE_LIMIT',providerStatus:429,attempts:1,retryStopReason:'request_budget'});
 assert.equal(t.fetches.length,1);assert.deepEqual(positive(t.sleeps),[]);
});
test('Retry-After seconds is not shortened by backoff or jitter',async()=>{
 const t=transport([response(429,{'retry-after':'12'}),200]);
 await t.budget.request(fixtureUrl);assert.deepEqual(t.fetches.map(f=>f.at),[0,12000]);
});
test('Retry-After HTTP date is not shortened',async()=>{
 const t=transport([response(503,{'retry-after':new Date(CLOCK+20000).toUTCString()}),200]);
 await t.budget.request(fixtureUrl);assert.deepEqual(t.fetches.map(f=>f.at),[0,20000]);
});
test('Retry-After above the 60s ceiling causes a visible failure without an early retry',async()=>{
 const t=transport([response(429,{'retry-after':'120'})]);await assert.rejects(t.budget.request(fixtureUrl),{code:'FEC_RATE_LIMIT',providerStatus:429,attempts:1});assert.equal(t.fetches.length,1);assert.deepEqual(positive(t.sleeps),[]);
});
test('401, 403, and ordinary 404 are not retried',async()=>{
 for(const status of [401,403,404]){const t=transport([status]);await assert.rejects(t.budget.request(fixtureUrl),{code:'FEC_REQUEST_FAILED',providerStatus:status,attempts:1});assert.equal(t.fetches.length,1);}
});
test('classified future period 404 remains a distinct non-retried availability response',async()=>{
 const t=transport([response(404,{'x-fixture-period-unavailable':'1'})]);
 await assert.rejects(t.budget.request(fixtureUrl),{code:'FEC_PERIOD_NOT_AVAILABLE',providerStatus:404,attempts:1});
 assert.equal(t.fetches.length,1);
});
test('network and body-decoder errors remain sanitized, bounded request failures',async()=>{
 let t=transport(Array.from({length:4},()=>new Error('private URL and credentials')));
 await assert.rejects(t.budget.request(fixtureUrl),error=>{assert.equal(error.code,'FEC_REQUEST_FAILED');assert.equal(error.attempts,4);assert.doesNotMatch(error.message,/private URL/);return true;});
 t=transport([new Response('x'.repeat(4*1024*1024+1))],1);
 await assert.rejects(t.budget.request(fixtureUrl),{code:'FEC_REQUEST_FAILED',providerStatus:200,attempts:1});
 assert.equal(t.fetches.length,1);
});
test('non-national URLs are rejected before any provider request or budget use',async()=>{
 const t=transport([]);
 for(const url of ['not-a-url',fixtureUrl.replace('https:','http:'),fixtureUrl.replace('schedule_b','schedule_a'),fixtureUrl+'&committee_id=C00000001',fixtureUrl+'&recipient_name=TEST',fixtureUrl.replace('two_year_transaction_period','cycle'),fixtureUrl.replace('https://','https://user:secret@'),fixtureUrl+'#fragment']){
  await assert.rejects(t.budget.request(url),{code:'INVALID_NATIONAL_VENDOR_ENDPOINT'});
 }
 assert.equal(t.fetches.length,0);assert.equal(t.budget.used(),0);
});
test('concurrent callers cannot reserve the same request slot',async()=>{
 const t=transport([200],1);
 const outcomes=await Promise.allSettled([t.budget.request(fixtureUrl),t.budget.request(fixtureUrl)]);
 assert.equal(outcomes[0].status,'fulfilled');assert.equal(outcomes[1].status,'rejected');assert.equal(outcomes[1].reason.code,'VENDOR_REQUEST_BUDGET_EXHAUSTED');assert.equal(t.budget.used(),1);
});
test('national plan argument and full-run ceilings remain unchanged',()=>{
 const plan='a'.repeat(64);
 const result=nationalVendorOptions(['--cycles=2026,2028,2030','--requests=8','--pages=2','--apply','--plan='+plan]);
 assert.deepEqual(plain(result),{cycles:[2026,2028,2030],requests:8,pages:2,mode:'apply',plan,output:null});
 assert.throws(()=>nationalVendorOptions(['--apply']),{code:'REVIEWED_VENDOR_PLAN_REQUIRED'});
 assert.throws(()=>nationalVendorOptions(['--requests=41']),{code:'INVALID_VENDOR_COLLECTION_BUDGET'});
});
const initial={id:'existing-scan',status:'paused',pages:711,records:71100,cursor:{last_index:'711'},cutoff:'2026-12-09',last_error:'FEC_REQUEST_FAILED'};
class Store {
 constructor(state=initial){this.states=new Map([[2026,structuredClone(state)]]);this.failures=[];this.commits=[];this.publication='existing-published-pointer';}
 async load(c){return structuredClone(this.states.get(c.cycle));}
 async start(){noIo();}
 async restart(){noIo();}
 async prepareAvailabilityRetry(){noIo();}
 async publishChunk(){noIo();}
 async commitPage(c,state,p){
  assert.equal(state.id,initial.id);const next={...state,pages:state.pages+1,records:state.records+p.items,cursor:p.cursor,last_error:null,status:p.complete?'publishing':'paused'};
  this.states.set(c.cycle,next);this.commits.push(next.pages);return structuredClone(next);
 }
 async fail(c,_state,code){this.failures.push(code);this.states.get(c.cycle).last_error=code;}
}
function collection(t,{cycles=[2026],holds=[],pages=2,store=new Store(),now=()=>new Date(CLOCK)}={}){
 const config={cycles,requests:t.budget.used()+t.budget.remaining(),pages};
 const client={query:async sql=>{
  assert.match(sql,/^SELECT /);if(sql.includes('money_import_scope_holds'))return {rows:holds};
  if(sql.includes('MAX(updated_at)'))return {rows:cycles.map(cycle=>({cycle,last_progress:cycle===2026?'2026-12-24T22:41:27Z':'2026-12-24T04:43:10Z'}))};
  noIo();
 }};
 const promise=collectNationalVendorCycles({client,config,apiKey:'synthetic-secret',requestBudget:t.budget,store,
  engine:options=>resumeMoneyLane({...options,now}),refreshIntervals});
 return {store,promise};
}
test('real engine and collector resume the same scan, cursor and cutoff after two 504s; never publish',async()=>{
 const t=transport([504,504,200,200]);const {store,promise}=collection(t);const result=await promise;
 assert.equal(result.ok,true);assert.equal(result.provider_requests,4);assert.equal(result.publication_changes,0);assert.deepEqual(plain(result.errors),[]);
 assert.equal(result.results[0].pages,713);assert.equal(result.results[0].staged_records,71300);assert.equal(result.results[0].pages_committed_this_run,2);
 const current=store.states.get(2026);assert.equal(current.id,initial.id);assert.equal(current.cutoff,initial.cutoff);assert.equal(current.last_error,null);
 assert.deepEqual(t.fetches.map(f=>new URL(f.url).searchParams.get('last_index')),['711','711','711','712']);
 assert.equal(store.publication,'existing-published-pointer');
});
test('real engine and collector persist a recurring 504 without changing cursor, pages or publication',async()=>{
 const t=transport([504,504,504,504]);const {store,promise}=collection(t);const result=await promise;
 assert.equal(result.ok,false);assert.equal(result.provider_requests,4);assert.equal(result.publication_changes,0);
 assert.deepEqual(plain(result.errors),[{cycle:2026,code:'FEC_REQUEST_FAILED',provider_status:504,attempts:4}]);
 assert.deepEqual(store.states.get(2026),initial);assert.deepEqual(store.failures,['FEC_REQUEST_FAILED']);assert.equal(store.commits.length,0);
});
test('retry budget exhaustion remains a failed collection, not a green paused result',async()=>{
 const t=transport([504,504],2);const {store,promise}=collection(t);const result=await promise;
 assert.equal(result.ok,false);assert.equal(result.budget_exhausted,true);assert.equal(result.provider_requests,2);
 assert.deepEqual(plain(result.errors),[{cycle:2026,code:'FEC_REQUEST_FAILED',provider_status:504,attempts:2,retry_stop_reason:'request_budget'}]);assert.deepEqual(store.failures,['FEC_REQUEST_FAILED']);
});
test('a successful page followed by unrequested budget pause is neutral and not stored as error',async()=>{
 const t=transport([200],1);const {store,promise}=collection(t);const result=await promise;
 assert.equal(result.ok,true);assert.equal(result.budget_exhausted,true);assert.equal(result.results[0].status,'paused_request_budget');
 assert.equal(store.states.get(2026).pages,712);assert.equal(store.states.get(2026).last_error,null);assert.deepEqual(store.failures,[]);assert.equal(result.publication_changes,0);
});
test('future periods not due and overlapping held scopes generate no provider requests',async()=>{
 const t=transport([]),store=new Store();for(const cycle of [2028,2030])store.states.set(cycle,{id:'future-'+cycle,status:'not_available_yet',pages:0,records:0,updatedAt:'2026-12-24T10:00:00Z'});
 const result=await collection(t,{cycles:[2026,2028,2030],holds:[{cycle:2026,scope_key:'committees:fixture'}],store}).promise;
 assert.equal(result.ok,true);assert.equal(result.provider_requests,0);assert.deepEqual(plain(result.results.map(r=>r.status)),['not_due','not_due','held_due_to_overlapping_vendor_scope']);assert.equal(result.publication_changes,0);
});
test('terminal archive page leaves snapshot publication disabled',async()=>{
 const t=transport([response(200,{},0)]);const {store,promise}=collection(t);const result=await promise;
 assert.equal(result.ok,true);assert.equal(result.results[0].status,'archive_complete_awaiting_publication');assert.equal(result.results[0].published,false);assert.equal(result.publication_changes,0);assert.equal(store.publication,'existing-published-pointer');
});
