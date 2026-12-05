import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createFecHttpClient} from '../services/fecHttpClient.js';
function fixture(statuses,header=null){let clock=0,calls=0;const starts=[],waits=[];const request=createFecHttpClient({now:()=>clock,sleep:async ms=>{clock+=ms;waits.push(ms);},fetchImpl:async()=>{starts.push(clock);const status=statuses[Math.min(calls++,statuses.length-1)];return {ok:status===200,status,headers:{get:()=>header},body:{cancel:async()=>{}},json:async()=>({results:[],pagination:{pages:0}})};}});return {request,starts,waits,calls:()=>calls};}
test('directory client retries transient failures and maintains four-second request spacing',async()=>{
 const f=fixture([504,429,200]);const result=await f.request('https://example.test/?api_key=secret');
 assert.deepEqual(result.results,[]);assert.equal(f.calls(),3);
 for(let i=1;i<f.starts.length;i++)assert.ok(f.starts[i]-f.starts[i-1]>=4000);
});
test('exhausted provider errors preserve safe status and attempts without leaking credentials',async()=>{
 const f=fixture([504]);await assert.rejects(f.request('https://example.test/?api_key=secret'),error=>{
  assert.equal(error.code,'FEC_REQUEST_FAILED');assert.equal(error.providerStatus,504);assert.equal(error.attempts,4);assert.doesNotMatch(error.message,/secret|api_key/);return true;
 });
});
test('long Retry-After stops instead of retrying before provider permission',async()=>{
 const f=fixture([429],'120');await assert.rejects(f.request('https://example.test'),{code:'FEC_RATE_LIMIT'});assert.equal(f.calls(),1);
});
test('directory importer shares the client and reports failed page and cycle without provider text',()=>{
 const source=fs.readFileSync(new URL('../scripts/import-fec-candidates.js',import.meta.url),'utf8');
 assert.match(source,/const requestDirectory = createFecHttpClient\(\)/);
 assert.match(source,/error\.cycle = cycle/);assert.match(source,/error\.page = page/);
 assert.match(source,/provider_status:error\.providerStatus/);assert.match(source,/attempts:error\.attempts/);
 assert.match(source,/INVALID_FEC_DIRECTORY_PAGE/);
 assert.doesNotMatch(source,/data\?\.message \|\| text/);
});
