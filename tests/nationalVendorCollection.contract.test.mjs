import test from 'node:test';
import assert from 'node:assert/strict';
import {nationalVendorOptions,fairVendorCycleOrder,createNationalVendorRequest} from '../services/nationalVendorCollectionProtocol.js';
import {nationalVendorPreflight,collectNationalVendorCycles} from '../services/nationalVendorCollection.js';
const config={cycles:[2026,2028,2030],requests:8,pages:2};
const url=cycle=>new URL(`https://api.open.fec.gov/v1/schedules/schedule_b/?api_key=SYNTHETIC_SECRET&two_year_transaction_period=${cycle}&max_date=2026-12-09`);
const fakeTime=()=>{let time=0;return {now:()=>time,sleep:async ms=>{time+=ms;},time:()=>time};};
function cycleDeps({holds=[],times=[],before={}}={}){const calls=[];return {calls,client:{query:async(sql,params)=>{calls.push({sql,params});return {rows:sql.includes('scope_holds')?holds:times};}},store:{load:async s=>before[s.cycle]||null,fail:async(c,s,code)=>calls.push({failure:code})},requestBudget:{remaining:()=>8,used:()=>0,request:async()=>({})}};}
test('CLI accepts only explicit bounded national vendor modes, rejects restart/filter/mutation ambiguity',()=>{
 assert.deepEqual(nationalVendorOptions([]).cycles,[2026,2028,2030]);assert.equal(nationalVendorOptions(['--check-storage']).mode,'check-storage');
 for(const args of [['--apply'],['--restart'],['--committees=C00648493'],['--requests=41'],['--cycles=2027'],['--apply','--check-storage'],['--pages=2','--pages=3']])assert.throws(()=>nationalVendorOptions(args));
 assert.equal(nationalVendorOptions(['--apply','--plan='+'a'.repeat(64)]).mode,'apply');
});
test('fair ordering prioritizes cycles with no scan then persisted oldest progress',()=>{
 assert.deepEqual(fairVendorCycleOrder([2026,2028,2030],[{cycle:2026,last_progress:'2026-12-09'},{cycle:2028,last_progress:'2026-12-08'}]),[2030,2028,2026]);
});
test('actual HTTP attempts include retries and cannot exceed the global budget',async()=>{
 const t=fakeTime();let attempts=0;const r=createNationalVendorRequest({requests:1,...t,fetchImpl:async()=>{attempts++;return new Response('',{status:503});}});
 await assert.rejects(r.request(url(2026)),{code:'FEC_REQUEST_FAILED',providerStatus:503,attempts:1,retryStopReason:'request_budget'});
 assert.equal(attempts,1);assert.equal(r.used(),1);assert.equal(r.remaining(),0);assert.equal(t.time(),0);
 // A new page that was never attempted is still a normal budget stop.
 await assert.rejects(r.request(url(2028)),{code:'VENDOR_REQUEST_BUDGET_EXHAUSTED'});
 assert.equal(attempts,1);assert.equal(r.used(),1);assert.equal(r.remaining(),0);
});
test('an actual error on the last permitted attempt is not misreported as a normal pause',async()=>{
 const t=fakeTime();const r=createNationalVendorRequest({requests:1,...t,fetchImpl:async()=>new Response('',{status:403})});
 await assert.rejects(r.request(url(2026)),{code:'FEC_REQUEST_FAILED'});assert.equal(r.used(),1);
});
test('request pacing, exact long numeric decoding and fixed endpoint are enforced',async()=>{
 const t=fakeTime(),starts=[];const r=createNationalVendorRequest({requests:3,...t,fetchImpl:async(u,opts)=>{starts.push(t.now());assert.equal(opts.redirect,'error');return new Response('{"results":[{"sub_id":4082420261584659287,"disbursement_amount":50595.60}],"pagination":{"pages":1}}');}});
 const a=await r.request(url(2026));await r.request(url(2028));assert.equal(a.results[0].sub_id,'4082420261584659287');assert.equal(a.results[0].disbursement_amount,'50595.60');assert.ok(starts[1]-starts[0]>=4000);
 const bad=url(2026);bad.searchParams.set('committee_id','C00648493');await assert.rejects(r.request(bad));assert.equal(r.used(),2);
});
test('Retry-After over the bounded wait stops without an early retry or leaked URL/body',async()=>{
 const t=fakeTime();let attempts=0;const r=createNationalVendorRequest({requests:8,...t,fetchImpl:async()=>{attempts++;return new Response('RAW_PROVIDER_BODY_SENTINEL',{status:429,headers:{'Retry-After':'120'}});}});
 try{await r.request(url(2026));assert.fail();}catch(e){assert.equal(e.code,'FEC_RATE_LIMIT');assert.equal(e.message.includes('SYNTHETIC_SECRET'),false);assert.equal(e.message.includes('RAW_PROVIDER_BODY_SENTINEL'),false);}assert.equal(attempts,1);
});
test('observed future-period unavailable response is classified without retrying broad scopes',async()=>{
 const t=fakeTime();const r=createNationalVendorRequest({requests:8,...t,fetchImpl:async()=>new Response(JSON.stringify({status:404,message:'two_year_transaction_period not found. Data exists for two_year_transaction_periods between 1976 and 2026.'}),{status:404})});
 await assert.rejects(r.request(url(2028)),{code:'FEC_PERIOD_NOT_AVAILABLE'});assert.equal(r.used(),1);
});
test('any committee vendor hold blocks overlapping national collection for that cycle',async()=>{
 const d=cycleDeps({holds:[{cycle:2026,scope_key:'committees:C00648493',reason:'review'}]});const seen=[];
 const result=await collectNationalVendorCycles({...d,config,apiKey:'test',engine:async({config:c})=>{seen.push(c.cycle);return {status:'not_available_yet'};}});
 assert.ok(!seen.includes(2026));assert.equal(result.results[0].status,'held_due_to_overlapping_vendor_scope');assert.equal(result.publication_changes,0);
});
test('archive completion never invokes real vendor snapshot publisher',async()=>{
 const d=cycleDeps();let published=0;d.store.publishChunk=async()=>{published++;throw Error('must not publish');};
 const result=await collectNationalVendorCycles({...d,config:{...config,cycles:[2026]},apiKey:'test',engine:async({store,config:c})=>store.publishChunk(c,{id:'scan',status:'publishing',pages:10,records:900})});
 assert.equal(published,0);assert.equal(result.results[0].status,'archive_complete_awaiting_publication');assert.equal(result.publication_changes,0);
});
test('previously completed archive is left unchanged and not repeatedly downloaded',async()=>{
 const d=cycleDeps({before:{2026:{id:'scan',status:'publishing',pages:10,records:900}}});let engineCalls=0;
 const result=await collectNationalVendorCycles({...d,config:{...config,cycles:[2026]},apiKey:'test',engine:async()=>{engineCalls++;}});
 assert.equal(engineCalls,0);assert.equal(result.results[0].pages_committed_this_run,0);
});
test('expected request exhaustion does not save a failure or clear holds/checkpoints',async()=>{
 const d=cycleDeps();const result=await collectNationalVendorCycles({...d,config:{...config,cycles:[2026]},apiKey:'test',engine:async({store,config:c})=>{await store.fail(c,{},'VENDOR_REQUEST_BUDGET_EXHAUSTED');throw Object.assign(new Error(),{code:'VENDOR_REQUEST_BUDGET_EXHAUSTED'});}});
 assert.equal(result.ok,true);assert.equal(result.budget_exhausted,true);assert.ok(!d.calls.some(c=>c.failure));
});
test('real collection failure is retained and stops later-cycle requests',async()=>{
 const d=cycleDeps();let called=0;const result=await collectNationalVendorCycles({...d,config,apiKey:'test',engine:async({store,config:c})=>{called++;await store.fail(c,{},'FEC_REQUEST_FAILED');throw Object.assign(new Error('secret'),{code:'FEC_REQUEST_FAILED',providerStatus:504});}});
 assert.equal(result.ok,false);assert.equal(called,1);assert.ok(d.calls.some(c=>c.failure==='FEC_REQUEST_FAILED'));assert.equal(JSON.stringify(result).includes('secret'),false);
});
test('preflight schema incompatibility is read-only and rolls back before provider/writer use',async()=>{
 const calls=[];const result=await nationalVendorPreflight({query:async(sql)=>{calls.push(sql);return {rows:[]};}},config,{});
 assert.equal(result.ok,false);assert.ok(result.missing.includes('money_import_pages.fingerprint'));assert.equal(calls.at(-1),'ROLLBACK');
 assert.ok(calls.every(sql=>!/\b(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|COMMIT)\b/.test(sql)));
});

test('real resume engine preserves committed cursor on budget pause, resumes next run and never publishes',async()=>{
 let state=null,rows=[],publisherCalls=0,lastError=null;
 const memory={
  load:async()=>state?structuredClone(state):null,
  start:async(c,cutoff)=>{state={id:'scan-memory',status:'paused',pages:0,records:0,cursor:{},cutoff};return structuredClone(state);},
  commitPage:async(c,s,page)=>{rows.push(...page.records);state={...state,pages:state.pages+1,records:rows.length,cursor:page.cursor,status:page.complete?(state.records?'publishing':'no_data'):'paused'};return structuredClone(state);},
  fail:async(c,s,code)=>{lastError=code;},publishChunk:async()=>{publisherCalls++;throw Error('no publish');}
 };
 const client={query:async()=>({rows:[]})};let used=0;
 const first={remaining:()=>1-used,used:()=>used,request:async()=>{if(used>=1)throw Object.assign(new Error(),{code:'VENDOR_REQUEST_BUDGET_EXHAUSTED'});used++;return {results:[{sub_id:'4082420261584659287',committee_id:'C00648493',two_year_transaction_period:'2026',disbursement_date:'2026-02-17',disbursement_amount:'57642.32'}],pagination:{pages:'1',last_indexes:{last_index:'4082420261584659287',last_disbursement_date:'2026-02-17'}}};}};
 const a=await collectNationalVendorCycles({client,config:{...config,cycles:[2026]},apiKey:'test',requestBudget:first,store:memory});
 assert.equal(a.ok,true);assert.equal(a.budget_exhausted,true);assert.equal(state.pages,1);assert.equal(state.records,1);assert.equal(state.cursor.last_index,'4082420261584659287');assert.equal(lastError,null);
 let secondUsed=0;const second={remaining:()=>2-secondUsed,used:()=>secondUsed,request:async url=>{secondUsed++;assert.equal(url.searchParams.get('last_index'),'4082420261584659287');assert.equal(url.searchParams.get('committee_id'),null);return {results:[],pagination:{pages:'0'}};}};
 const b=await collectNationalVendorCycles({client,config:{...config,cycles:[2026]},apiKey:'test',requestBudget:second,store:memory});
 assert.equal(b.results[0].status,'archive_complete_awaiting_publication');assert.equal(state.pages,2);assert.equal(state.records,1);assert.equal(publisherCalls,0);assert.equal(b.publication_changes,0);
});

test('read-only plan stays stable as progress/holds change but binds budgets, schema and source fingerprints',async()=>{
 const {NATIONAL_VENDOR_STORAGE_COLUMNS}=await import('../services/nationalVendorCollection.js');
 let holdRows=[],stateRows=[];
 const columns=Object.entries(NATIONAL_VENDOR_STORAGE_COLUMNS).flatMap(([table_name,fields])=>fields.map(column_name=>({table_name,column_name,data_type:column_name==='payload'||['cursor','config','committees'].includes(column_name)?'jsonb':'text'})));
 const calls=[];const client={query:async sql=>{calls.push(sql);if(sql.includes('information_schema'))return {rows:columns};if(sql.includes('SELECT version'))return {rows:[{version:1}]};if(sql.includes('SELECT cycle_year'))return {rows:[{cycle_year:2026},{cycle_year:2028},{cycle_year:2030}]};if(sql.includes('scope_holds'))return {rows:holdRows};if(sql.includes('FROM public.money_import_checkpoints'))return {rows:stateRows};if(sql.includes('current_database'))return {rows:[{database_name:'testdb'}]};return {rows:[]};}};
 const a=await nationalVendorPreflight(client,config,{helper:'same'});holdRows=[{cycle:2026,scope_key:'committees:C00648493'}];stateRows=[{cycle:2026,last_progress:'2026-12-09'}];
 const b=await nationalVendorPreflight(client,config,{helper:'same'});assert.equal(a.plan,b.plan);assert.equal(b.vendor_holds.length,1);
 assert.notEqual((await nationalVendorPreflight(client,{...config,requests:9},{helper:'same'})).plan,a.plan);
 assert.notEqual((await nationalVendorPreflight(client,config,{helper:'changed'})).plan,a.plan);
 assert.ok(calls.every(sql=>!/\b(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|COMMIT)\b/.test(sql)));
});
