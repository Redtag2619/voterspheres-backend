import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {directoryCycles,dedupeCandidateCycles,checkCandidateCycleStorage} from '../scripts/lib/candidateDirectoryIdentity.mjs';
const composite={name:'candidate_cycle',unique:true,valid:true,ready:true,immediate:true,plain:true,columns:['fec_candidate_id','election_year'],predicate:'(fec_candidate_id IS NOT NULL)'};
const candidate=(year,name='Candidate')=>({fec_candidate_id:'S6VA00093',election_year:year,full_name:name});

test('same FEC ID retains separate 2026, 2028 and 2030 records',()=>{
 const rows=dedupeCandidateCycles([candidate(2026),candidate(2028),candidate(2030)]);
 assert.deepEqual(rows.map(row=>row.election_year),[2026,2028,2030]);
});
test('duplicates collapse only inside their own cycle and reprocessing is stable',()=>{
 const rows=dedupeCandidateCycles([candidate(2026,'old'),candidate(2028,'future'),candidate(2026,'updated')]);
 assert.deepEqual(rows.map(row=>[row.election_year,row.full_name]),[[2026,'updated'],[2028,'future']]);
 assert.deepEqual(dedupeCandidateCycles(rows),rows);
});
test('explicit historical and future cycles validate without silently dropping invalid values',()=>{
 assert.deepEqual(directoryCycles('2026,2024,2028,2030,2028'),[2026,2024,2028,2030]);
 for(const bad of ['2027','2028,','nonsense','1998','2202']) assert.throws(()=>directoryCycles(bad),{code:'INVALID_DIRECTORY_CYCLES'});
 assert.throws(()=>dedupeCandidateCycles([candidate(2027)]),{code:'INVALID_DIRECTORY_IDENTITY'});
 assert.throws(()=>dedupeCandidateCycles([{...candidate(2026),fec_candidate_id:''}]),{code:'INVALID_DIRECTORY_IDENTITY'});
});
test('storage check accepts partial/full composite indexes and performs SELECT only',async()=>{
 for(const predicate of [null,'(fec_candidate_id IS NOT NULL)']){
  const client={query:async sql=>{assert.match(sql,/^\s*SELECT/);assert.doesNotMatch(sql,/ALTER|CREATE|DROP/);return {rows:[{...composite,predicate}]};}};
  assert.equal((await checkCandidateCycleStorage(client)).ok,true);
 }
});
test('legacy single-ID uniqueness and incompatible storage fail without modifying schema',async()=>{
 for(const row of [{...composite,columns:['fec_candidate_id']},{...composite,valid:false},{...composite,immediate:false},{...composite,predicate:'election_year = 2026'}]){
  const expected=row.columns.length===1?'LEGACY_CANDIDATE_ID_UNIQUENESS':'CANDIDATE_CYCLE_INDEX_REQUIRED';
  await assert.rejects(checkCandidateCycleStorage({query:async()=>({rows:[row]})}),{code:expected});
 }
 await assert.rejects(checkCandidateCycleStorage({query:async()=>({rows:[]})}),{code:'CANDIDATE_CYCLE_INDEX_REQUIRED'});
});

const source=fs.readFileSync(new URL('../scripts/import-fec-candidates.js',import.meta.url),'utf8');
async function run({dry=false,cycles='2026,2028',indexes=[composite],failInsert=false,empty=false,args=[],key='test-key'}={}){
 const calls=[],requests=[],logs=[];let ended=false;
 const pool={query:async(sql,values)=>{
  calls.push({sql,values});if(/^\s*SELECT/.test(sql)) return {rows:indexes};
  assert.match(sql,/INSERT INTO candidates/);
  if(failInsert)throw Error('fixture insert failure');
  return {rows:[{id:calls.length,fec_candidate_id:values[0],full_name:values[1]}]};
 },end:async()=>{ended=true;}};
 const context=vm.createContext({pool,directoryCycles,dedupeCandidateCycles,checkCandidateCycleStorage,URL,
  process:{env:{FEC_API_KEY:key,FEC_CYCLES:cycles,FEC_DRY_RUN:String(dry)},argv:['node','import-fec-candidates.js',...args],exitCode:0},
  console:{log:(...values)=>logs.push(values),error(){}},fetch:async address=>{
   const url=new URL(address);requests.push(url);
   return {ok:true,text:async()=>JSON.stringify({results:empty?[]:[{candidate_id:'S6VA00093',name:'Candidate',state:'VA',office:'S'}],pagination:{pages:1}})};
  },});
 const executable=source.replace(/^import .*;\n/gm,'').replace('main().catch(', 'this.completion = main().catch(');
 vm.runInContext('const createFecHttpClient = () => async url => JSON.parse(await (await fetch(url)).text());\n'+executable,context);await context.completion;
 return {calls,requests,logs,ended,exitCode:context.process.exitCode};
}
test('actual dry-run fetches each cycle but never connects, changes schema or writes records',async()=>{
 const result=await run({dry:true});
 assert.equal(result.exitCode,0);assert.equal(result.calls.length,0);assert.equal(result.ended,true);
 assert.deepEqual(result.requests.map(url=>url.searchParams.get('cycle')),['2026','2028']);
 const sample=JSON.parse(result.logs.find(row=>String(row[0]).startsWith('[\n'))[0]);
 assert.deepEqual(sample.map(row=>row.election_year),[2026,2028]);
});
test('actual importer writes a distinct key per cycle and infers the partial composite index',async()=>{
 const result=await run();assert.equal(result.exitCode,0);
 const inserts=result.calls.filter(call=>/INSERT INTO/.test(call.sql));
 assert.deepEqual(inserts.map(call=>[call.values[0],call.values[11]]),[['S6VA00093',2026],['S6VA00093',2028]]);
 for(const {sql} of inserts){
  assert.match(sql,/ON CONFLICT \(fec_candidate_id, election_year\) WHERE fec_candidate_id IS NOT NULL/);
  const updates=sql.split('DO UPDATE SET')[1].split('RETURNING')[0];
  assert.doesNotMatch(updates,/\b(election_year|contact_source|contact_verified|website|phone|contact_email|last_contact_update)\s*=/);
 }
 assert.doesNotMatch(source,/ALTER TABLE|CREATE UNIQUE INDEX|DROP INDEX|DELETE FROM|candidate_profiles/);
});
test('actual importer blocks legacy schema before provider calls',async()=>{
 const result=await run({indexes:[{...composite,columns:['fec_candidate_id']}]});
 assert.equal(result.exitCode,1);assert.equal(result.requests.length,0);assert.equal(result.calls.length,1);assert.equal(result.ended,true);
});
test('storage-only CLI works without a key or provider calls',async()=>{
 const result=await run({args:['--check-storage'],key:''});
 assert.equal(result.exitCode,0);assert.equal(result.requests.length,0);assert.equal(result.calls.length,1);
});
test('empty provider data performs no upserts; failed upserts return nonzero',async()=>{
 const empty=await run({empty:true});assert.equal(empty.exitCode,0);assert.equal(empty.calls.length,1);
 const failure=await run({failInsert:true});assert.equal(failure.exitCode,1);assert.equal(failure.ended,true);
});

test('catalog column names use text arrays for pg decoding', async () => {
  await checkCandidateCycleStorage({query: async sql => {
    assert.match(sql, /ARRAY\(SELECT a\.attname::text FROM/);
    return {rows: [composite]};
  }});
});
