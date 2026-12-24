import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync,copyFileSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {monitorConfig,runningSummary,failedSummary,finalSummary,finalDisposition,evaluateCycle,evaluateUnknown,readFecTelemetry,FEC_TELEMETRY_SQL} from '../services/fecCronTelemetry.mjs';

const NOW=Date.parse('2026-12-24T16:26:00Z');
const date=(hours=0)=>new Date(NOW-hours*3600000).toISOString();
const run=(cycle,status='complete',summaryStatus='completed',startHours=2,endHours=1)=>({id:String(cycle),status,started_at:date(startHours),completed_at:date(endHours),summary:{cycle,status:summaryStatus}});
const config=monitorConfig({});

test('default covers all three cycles, legacy primary remains compatible',()=>{
 assert.deepEqual(config.cycles,[2026,2028,2030]);
 assert.equal(config.primaryCycle,2026);
 assert.deepEqual(monitorConfig({FEC_DEFAULT_CYCLE:'2032'}).cycles,[2026,2028,2030,2032]);
 assert.equal(monitorConfig({FEC_MONITOR_CYCLES:'2030,2028,2028',FEC_DEFAULT_CYCLE:'2030'}).primaryCycle,2030);
});
test('explicit monitor cycles are deduplicated, sorted and strictly validated',()=>{
 assert.deepEqual(monitorConfig({FEC_MONITOR_CYCLES:'2030,2026,2030'}).cycles,[2026,2030]);
 for(const bad of ['', '2027','2026,','2026,NaN','2e3','2024','10000','2026; SELECT'])
   assert.throws(()=>monitorConfig({FEC_MONITOR_CYCLES:bad}));
 assert.throws(()=>monitorConfig({JOB_STALE_HOURS:'0'}));
 assert.throws(()=>monitorConfig({JOB_MAX_RUNTIME_MINUTES:'NaN'}));
});
test('running and failed summaries retain cycle and sanitize error metadata',()=>{
 assert.deepEqual(runningSummary(2028),{cycle:2028,status:'running',fec_cron_telemetry_version:2});
 assert.deepEqual(failedSummary(2030,{code:'FEC_REQUEST_FAILED',providerStatus:504}),{cycle:2030,status:'failed',code:'FEC_REQUEST_FAILED',provider_status:504,fec_cron_telemetry_version:2});
 assert.equal(failedSummary(2026,{code:'secret URL query',providerStatus:'token'}).code,'SYNC_FAILED');
 assert.equal(failedSummary(2026,{providerStatus:0}).provider_status,null);
});
test('completed summary retains cycle, counts, PAC omissions and existing-data indication',()=>{
 const s=finalSummary(2026,{status:'completed_with_skipped_pac',fetched:4621,fundraising_stored:4621,pac_skipped_candidates:4616,preserved_existing:false});
 assert.equal(s.cycle,2026);assert.equal(s.stored,4621);assert.equal(s.pac_skipped_candidates,4616);assert.equal(s.preserved_existing,false);
});
test('expected partial and no-data preserve prior successful exit policy',()=>{
 for(const [status,expected] of [['completed',0],['completed_with_skipped_pac',0],['no_data',0],['unexpected',1]])
   assert.equal(finalDisposition({ok:true,status}).exitCode,expected);
 assert.equal(finalDisposition({ok:false,status:'completed'}).exitCode,1);
});
test('healthy three-cycle partial coverage produces warning, not alert',()=>{
 for(const cycle of config.cycles){
  const r=run(cycle,'degraded','completed_with_skipped_pac');
  const x=evaluateCycle(cycle,r,r,config,NOW);
  assert.equal(x.alerts.length,0);assert.equal(x.warnings.length,1);assert.equal(x.freshness,'current');
 }
});
test('new failed execution remains an alert despite recent older success',()=>{
 const r=run(2028,'failed','failed',.25,.2);
 const x=evaluateCycle(2028,r,run(2028),config,NOW);
 assert.equal(x.freshness,'current');assert.match(x.alerts.join(),/latest status failed/);
});
test('in-progress and stale running executions are distinguished',()=>{
 const recent={...run(2030,'running','running',.25),completed_at:null};
 assert.equal(evaluateCycle(2030,recent,run(2030),config,NOW).alerts.length,0);
 const stalled={...recent,started_at:date(3)};
 assert.match(evaluateCycle(2030,stalled,run(2030),config,NOW).alerts.join(),/beyond allowed runtime/);
});
test('no data is warning, not a fresh success; missing or stale evidence remains an alert',()=>{
 const r=run(2028,'degraded','no_data');
 for(const last of [null,run(2028,'complete','completed',50,49)]){
  const x=evaluateCycle(2028,r,last,config,NOW);
  assert.equal(x.warnings.length,1);assert.equal(x.alerts.length,1);
 }
 assert.equal(evaluateCycle(2028,r,run(2028),config,NOW).alerts.length,0);
});
test('missing run and invalid/future success timestamp never certify freshness',()=>{
 assert.ok(evaluateCycle(2030,null,null,config,NOW).alerts.length>=1);
 for(const completed_at of [null,'invalid',date(-1)])
   assert.equal(evaluateCycle(2030,run(2030),{...run(2030),completed_at},config,NOW).freshness,'missing_or_stale');
});
test('unscoped failure remains unresolved until every monitored cycle has a later successful run',()=>{
 const unknown={id:'700',status:'failed',started_at:date(3),completed_at:date(2.9)};
 const successes={2026:run(2026),2028:run(2028),2030:run(2030)};
 assert.equal(evaluateUnknown(unknown,successes,config.cycles,NOW).status,'historical_superseded_for_monitored_cycles');
 for(const cycle of config.cycles){
  assert.equal(evaluateUnknown(unknown,{...successes,[cycle]:run(cycle,'complete','completed',4,2)},config.cycles,NOW).status,'unresolved');
  assert.equal(evaluateUnknown(unknown,{...successes,[cycle]:null},config.cycles,NOW).status,'unresolved');
 }
 assert.equal(evaluateUnknown({...unknown,started_at:date(.1)},successes,config.cycles,NOW).alerts.length,1);
 assert.equal(evaluateUnknown({...unknown,status:'running',started_at:null},successes,config.cycles,NOW).alerts.length,1);
});
test('read-only FEC query chooses latest per cycle independent of success and surfaces unscoped problems',async()=>{
 const calls=[];
 const client={query:async(sql,args)=>{
  calls.push([sql,args]);
  if(sql.includes('to_regclass'))return {rows:[{name:'production_job_runs'}]};
  if(sql===FEC_TELEMETRY_SQL.latest) return {rows:[Number(args[0])===2028?run(2028,'failed','failed',.4,.3):run(Number(args[0]),'degraded','completed_with_skipped_pac')]};
  if(sql===FEC_TELEMETRY_SQL.successful)return {rows:[run(Number(args[0]))]};
  if(sql===FEC_TELEMETRY_SQL.unknown)return {rows:[{id:'x',status:'failed',started_at:date(.1)}]};
  throw Error('unexpected query');
 }};
 const r=await readFecTelemetry(client,config,NOW);
 assert.deepEqual(Object.keys(r.byCycle),['2026','2028','2030']);
 assert.equal(r.primaryLatest.summary.cycle,2026);
 assert.match(r.alerts.join(),/fec-sync\/2028: latest status failed/);
 assert.match(r.alerts.join(),/without valid cycle telemetry/);
 assert.equal(calls.length,8);
 assert.equal(calls.every(([sql])=>/^SELECT\b/.test(sql)),true);
 assert.match(FEC_TELEMETRY_SQL.unknown,/!~/);
 assert.match(FEC_TELEMETRY_SQL.successful,/completed_with_skipped_pac/);
 assert.doesNotMatch(FEC_TELEMETRY_SQL.latest,/completed_with_skipped_pac/);
});
test('missing telemetry table fails closed without querying absent table',async()=>{
 let n=0;
 const r=await readFecTelemetry({query:async()=>{n++;return {rows:[{name:null}]};}},config,NOW);
 assert.equal(n,1);assert.match(r.alerts.join(),/monitoring table unavailable/);
});

// Execute the actual runner/monitor scripts in a disposable repo using stub
// imports. No production credentials, network, postgres package or DB access.
const sourceRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
function fixture(){
 const root=mkdtempSync(path.join(os.tmpdir(),'fec-telemetry-contract-'));
 for(const f of ['scripts/runFecReliabilitySync.mjs','scripts/monitorProductionReliability.mjs','services/fecCronTelemetry.mjs']){
  mkdirSync(path.dirname(path.join(root,f)),{recursive:true});copyFileSync(path.join(sourceRoot,f),path.join(root,f));
 }
 for(const folder of ['config','utils','node_modules/dotenv'])mkdirSync(path.join(root,folder),{recursive:true});
 writeFileSync(path.join(root,'package.json'),'{"type":"module"}');
 writeFileSync(path.join(root,'node_modules/dotenv/package.json'),'{"type":"module","exports":{"./config":"./config.js"}}');
 writeFileSync(path.join(root,'node_modules/dotenv/config.js'),'export {};');
 writeFileSync(path.join(root,'utils/electionCycle.js'),'export const normalizeFederalElectionCycle=x=>Number(x);');
 writeFileSync(path.join(root,'services/fec.service.js'),`
 export async function syncFundraisingFromFec(options) {
   if(options.syncContacts!==false)throw Error('unexpected contacts');
   if(process.env.FIXTURE_CASE==='failure')throw Object.assign(Error('secret'),{code:'FEC_REQUEST_FAILED',providerStatus:504});
   if(process.env.FIXTURE_CASE==='incomplete')return {ok:false};
   return {ok:true,status:'completed_with_skipped_pac',cycle:options.cycle,fetched:10,fundraising_stored:10,pac_skipped_candidates:5};
 }
 `);
 writeFileSync(path.join(root,'config/database.js'),`
 import {appendFileSync} from 'node:fs';
 const log=(sql,args=[])=>appendFileSync('queries.jsonl',JSON.stringify({sql,args})+'\\n');
 const moment=new Date().toISOString();
 const row=(cycle,status='degraded',summaryStatus='completed_with_skipped_pac')=>({id:cycle,status,started_at:moment,completed_at:moment,summary:{cycle:Number(cycle),status:summaryStatus}});
 const client={on(){},release(){},async query(sql,args=[]){
   log(sql,args);
   if(sql.includes('pg_try_advisory_lock'))return {rows:[{acquired:process.env.FIXTURE_CASE!=='locked'}]};
   if(sql.includes('INSERT INTO production_job_runs'))return {rows:[{id:42}]};
   if(sql.includes('to_regclass'))return {rows:[{name:args[0]}]};
   if(sql.includes("COALESCE(summary->>'cycle'"))return {rows:[]};
   if(sql.includes('FROM production_job_runs'))return {rows:[row(args[0],process.env.FIXTURE_CASE==='monitor_failed'&&args[0]==='2028'&&!sql.includes('completed_at IS NOT NULL')?'failed':'degraded')]};
   if(sql.includes('FROM polling_ingestion_runs'))return {rows:[{status:'complete',started_at:moment,completed_at:moment,at:moment}]};
   if(sql.includes('FROM polling_results'))return {rows:[{temporal_scope:'election_cycle',latest_survey:moment,future_answers:'0'}]};
   return {rows:[]};
 }};
 export default {connect:async()=>client,end:async()=>{}};
 `);
 return root;
}
function execute(t,script,scenario,args=[]){
 const root=fixture();t.after(()=>rmSync(root,{recursive:true,force:true}));
 const result=spawnSync(process.execPath,[path.join(root,script),...args],{cwd:root,env:{...process.env,FIXTURE_CASE:scenario,FEC_DEFAULT_CYCLE:'2026',FEC_MONITOR_CYCLES:'2026,2028,2030',JOB_STALE_HOURS:'30',JOB_MAX_RUNTIME_MINUTES:'120',POLLING_STALE_DAYS:'14'},encoding:'utf8',timeout:10000});
 if(result.error)throw result.error;
 const queries=readFileSync(path.join(root,'queries.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
 return {result,queries};
}
test('actual runner scopes start and completion and preserves partial exit zero',t=>{
 const {result,queries}=execute(t,'scripts/runFecReliabilitySync.mjs','success',['--cycle=2028']);
 assert.equal(result.status,0,result.stderr);
 assert.equal(JSON.parse(queries.find(q=>q.sql.startsWith('INSERT')).args[0]).cycle,2028);
 const end=queries.find(q=>q.sql.startsWith('UPDATE'));
 assert.equal(end.args[1],'degraded');assert.equal(JSON.parse(end.args[2]).cycle,2028);
 assert.equal(JSON.parse(result.stdout).fec_cron_telemetry_version,2);
 assert.ok(queries.some(q=>q.sql.includes('pg_advisory_unlock')));
});
test('actual runner scopes failure and exits nonzero with sanitized status',t=>{
 const {result,queries}=execute(t,'scripts/runFecReliabilitySync.mjs','failure',['--cycle=2030']);
 assert.equal(result.status,1);
 const end=queries.find(q=>q.sql.startsWith('UPDATE'));
 const s=JSON.parse(end.args[1]);assert.equal(s.cycle,2030);assert.equal(s.provider_status,504);
 assert.doesNotMatch(result.stderr,/secret/);assert.equal(JSON.parse(result.stderr).code,'FEC_REQUEST_FAILED');
});
test('actual runner lock contention never inserts telemetry or starts the sync',t=>{
 const {result,queries}=execute(t,'scripts/runFecReliabilitySync.mjs','locked',['--cycle=2030']);
 assert.equal(result.status,1);assert.equal(queries.filter(q=>q.sql.startsWith('INSERT')||q.sql.startsWith('UPDATE')).length,0);
 assert.equal(JSON.parse(result.stderr).cycle,2030);
});
test('actual monitor keeps legacy jobs slot, all-cycle warnings and read-only queries',t=>{
 const {result,queries}=execute(t,'scripts/monitorProductionReliability.mjs','monitor_ok');
 assert.equal(result.status,0,result.stderr);
 const report=JSON.parse(result.stdout);
 assert.deepEqual(report.monitored_fec_cycles,[2026,2028,2030]);assert.equal(report.jobs['fec-sync'].summary.cycle,2026);
 assert.equal(report.alerts.length,0);assert.equal(report.warnings.length,3);assert.equal(report.jobs.polling.status,'complete');
 assert.ok(queries[0].sql.includes('REPEATABLE READ READ ONLY'));
 assert.ok(queries.every(q=>/^(SELECT|BEGIN|SET LOCAL|ROLLBACK)\b/.test(q.sql)));
});
test('actual monitor exits one on a newer 2028 failure even with older success',t=>{
 const {result}=execute(t,'scripts/monitorProductionReliability.mjs','monitor_failed');
 assert.equal(result.status,1);
 assert.match(JSON.parse(result.stdout).alerts.join(),/fec-sync\/2028: latest status failed/);
});
