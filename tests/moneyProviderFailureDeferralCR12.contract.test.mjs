import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {TARGET,MAX_DEFERRAL_MS,captureIncident,parseArgs,planApproval,evaluateApproval,manageDeferral,checkHeldProviderDeferral} from '../services/moneyProviderFailureDeferralCR12.js';
import {heldScopeWarning} from '../services/moneyScopeHold.js';
const NOW='2026-12-29T19:00:00.000Z', UNTIL='2027-01-01T19:00:00.000Z', REASON='Operator defers unresolved national gateway timeout for 72 hours';
const args={mode:'preview',expiresAt:UNTIL,reason:REASON};
const raw=(patch={})=>({...TARGET,scan_lane:'vendors',scan_cycle:2026,scan_scope:'national',published_scan_id:null,published_at:null,completed_at:null,needs_scores:false,updated_at:new Date(TARGET.updated_at),held_at:new Date(TARGET.held_at),snapshot_text:'synthetic private cursor and hold evidence',...patch});
const incident=captureIncident(raw());
const approval=(p={})=>({scan_id:TARGET.scan_id,evidence_sha256:incident.evidence_sha256,plan_sha256:planApproval(incident,args,NOW,true).plan_sha256,approved_at:new Date(NOW),expires_at:new Date(UNTIL),reason:REASON,provider_status_reported:504,schema_created:true,...p});
function fixture({row=raw(),table=false,stored=null,clock=NOW,lock=true,tx=true,shape=true,breakOn='',failRollback=false,afterWriteDrift=false}={}){
 let currentTable=table,currentApproval=stored,write=false,inTx=false,savedTable=table,savedApproval=stored;
 const calls=[],released=[];
 const client={async query(sql,params){
  calls.push([sql,params]);
  if((breakOn&&sql===breakOn)||(failRollback&&sql==='ROLLBACK'))throw Object.assign(Error('secret connection details'),{code:'XX000'});
  if(sql.startsWith('BEGIN')){write=sql.endsWith('READ WRITE');inTx=true;savedTable=currentTable;savedApproval=currentApproval;return {rows:[]};}
  if(sql==='ROLLBACK'){currentTable=savedTable;currentApproval=savedApproval;inTx=false;return {rows:[]};}
  if(sql==='COMMIT'){inTx=false;return {rows:[]};}
  if(sql.startsWith('SET LOCAL'))return {rows:[]};
  if(sql.startsWith("SELECT current_setting"))return {rows:[{read_only:tx?(write?'off':'on'):'bad',isolation:write?'read committed':'repeatable read',timezone:'UTC',row_security:'off'}]};
  if(sql.includes('pg_try_advisory_xact_lock'))return {rows:[{acquired:lock}]};
  if(sql.includes('CR12 incident snapshot')){assert.deepEqual(params,['vendors',2026,'national']);return {rows:row?[afterWriteDrift&&currentApproval?{...row,snapshot_text:'changed'}:row]:[]};}
  if(sql.includes("to_regclass('public.money_provider_failure_deferrals_cr12') AS relation"))return {rows:[{relation:currentTable?'money_provider_failure_deferrals_cr12':null}]};
  if(sql.includes('CR12 storage shape'))return {rows:[{valid:shape}]};
  if(sql.startsWith('SELECT scan_id::text')){assert.deepEqual(params,[TARGET.scan_id]);return {rows:currentApproval?[currentApproval]:[]};}
  if(sql.startsWith('SELECT clock_timestamp()'))return {rows:[{now_utc:new Date(clock)}]};
  if(sql.startsWith('CREATE TABLE public.money_provider_failure_deferrals_cr12')){assert.ok(write&&inTx);currentTable=true;return {rows:[]};}
  if(sql.startsWith('INSERT INTO public.money_provider_failure_deferrals_cr12')){assert.ok(write&&inTx);assert.equal(currentApproval,null);
   currentApproval={scan_id:params[0],evidence_sha256:params[1],plan_sha256:params[2],approved_at:params[3],expires_at:params[4],reason:params[5],provider_status_reported:504,schema_created:params[6]};
   return {rows:[{scan_id:params[0]}]};}
  assert.fail('unexpected query '+sql);
 },release(d){released.push(d);}};
 return {client,db:{async connect(){calls.push(['connect']);return client;}},calls,released,get approval(){return currentApproval;},get table(){return currentTable;}};
}
test('explicit approval CLI and canonical expiry; no renew, auto-approve, scope overrides or extra flags',()=>{
 assert.equal(parseArgs(['--preview','--expires-at='+UNTIL,'--reason='+REASON]).mode,'preview');
 assert.deepEqual(parseArgs(['--verify']),{mode:'verify'});
 for(const a of [[],['--resume'],['--verify','--lane=donors'],['--apply','--expires-at='+UNTIL,'--reason='+REASON],['--preview','--expires-at=2027-01-01','--reason='+REASON],['--preview','--expires-at='+UNTIL,'--reason='+REASON,'--reason=duplicate'],['--preview','--expires-at='+UNTIL,'--reason='+REASON,'--scope=national']])assert.throws(()=>parseArgs(a),{code:'CR12_INVALID_ARGUMENT'});
});
test('incident identity is pinned to observed held scan, original checkpoint and lack of publication',()=>{
 for(const patch of [{lane:'donors'},{cycle:2028},{scope_key:'committees:C00524181'},{scan_id:'different'},{scan_scope:'other'},{pages:779},{records:'77801'},{hold_reason:'different'},{held_at:null},{updated_at:new Date(NOW)},{last_error:'other'},{status:'publishing'},{published_scan_id:TARGET.scan_id},{published_at:new Date(NOW)},{needs_scores:true},{completed_at:new Date(NOW)}])assert.throws(()=>captureIncident(raw(patch)),{code:'CR12_INCIDENT_CHANGED'});
 assert.notEqual(captureIncident(raw({snapshot_text:'new cursor'})).evidence_sha256,incident.evidence_sha256);
 assert.doesNotMatch(JSON.stringify(incident),/synthetic private cursor/);
});
test('preview binds evidence, expiry, reason and schema intent; maximum 7 days and no expired plan',()=>{
 const p=planApproval(incident,args,NOW,true);
 assert.equal(p.plan_sha256.length,64);
 for(const change of [{expiresAt:'2027-01-02T19:00:00.000Z'},{reason:'Changed operator approval reason'}])assert.notEqual(planApproval(incident,{...args,...change},NOW,true).plan_sha256,p.plan_sha256);
 assert.notEqual(planApproval(incident,args,NOW,false).plan_sha256,p.plan_sha256);
 for(const expiresAt of [NOW,'2026-12-28T19:00:00.000Z',new Date(Date.parse(NOW)+MAX_DEFERRAL_MS+1).toISOString(),'2027-01-01'])assert.throws(()=>planApproval(incident,{...args,expiresAt},NOW,true),{code:'CR12_INVALID_EXPIRY'});
 assert.equal(planApproval(incident,{...args,expiresAt:new Date(Date.parse(NOW)+MAX_DEFERRAL_MS).toISOString()},NOW,true).proposal.schema_creation_required,true);
});
test('active, absent, expired, changed, malformed or future approval distinct; exact expiry fails',()=>{
 assert.equal(evaluateApproval(incident,null,NOW).status,'not_approved');
 assert.equal(evaluateApproval(incident,approval(),NOW).active,true);
 assert.deepEqual(evaluateApproval(incident,approval(),UNTIL),{status:'expired',active:false,expires_at:UNTIL});
 assert.equal(evaluateApproval(captureIncident(raw({snapshot_text:'new cursor'})),approval(),NOW).status,'incident_changed');
 for(const p of [{plan_sha256:'0'.repeat(64)},{reason:'tampered reason text'},{provider_status_reported:503},{approved_at:'2026-12-30T00:00:00.000Z'},{approved_at:'2026-12-20T00:00:00.000Z'},{expires_at:'2027-01-10T19:00:00.000Z'}])assert.equal(evaluateApproval(incident,approval(p),NOW).active,false);
});
test('preview uses verified read-only transaction and no lock, DDL, insert, provider or raw cursor disclosure',async()=>{
 const f=fixture(),r=await manageDeferral(f.db,args);
 assert.equal(r.status,'cr12_deferral_plan_ready');assert.equal(r.deferral_records_written,0);assert.equal(r.schema_changes,0);
 assert.equal(r.read_only_transaction_confirmed,true);assert.equal(r.proposal.schema_creation_required,true);
 assert.equal(f.calls[1][0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 assert.ok(!f.calls.some(([s])=>/^(CREATE|INSERT|UPDATE|DELETE)|advisory|FOR UPDATE/.test(s)));
 assert.equal(f.calls.at(-1)[0],'ROLLBACK');assert.deepEqual(f.released,[false]);assert.doesNotMatch(JSON.stringify(r),/synthetic private cursor/);
});
test('exact apply locks shared writer key and incident rows, writes one approval only and verifies before commit',async()=>{
 const f=fixture(),preview=await manageDeferral(f.db,args);
 f.calls.length=0;const r=await manageDeferral(f.db,{...args,mode:'apply',expected:preview.plan_sha256});
 assert.equal(r.status,'cr12_deferral_committed');assert.equal(r.schema_changes,1);assert.equal(r.deferral_records_written,1);assert.equal(r.checkpoint_records_changed,0);
 assert.ok(f.calls.some(([s])=>s.includes("pg_try_advisory_xact_lock(hashtextextended('voterspheres:fec-sync',0))")));
 assert.ok(f.calls.some(([s])=>s.endsWith('FOR UPDATE OF c,s,h')));
 assert.equal(f.calls.filter(([s])=>/^INSERT/.test(s)).length,1);
 assert.ok(!f.calls.some(([s])=>/^(UPDATE|DELETE)/.test(s)));assert.equal(f.calls.at(-1)[0],'COMMIT');
 assert.equal((await manageDeferral(f.db,{mode:'verify'})).status,'cr12_active_deferral_verified');
});
test('wrong hash, lock busy, schema drift, invalid transaction, absent scope and changed incident block writes',async()=>{
 const expected=planApproval(incident,args,NOW,true).plan_sha256;
 for(const [opts,code,plan] of [[{},'CR12_PLAN_MISMATCH','0'.repeat(64)],[{lock:false},'CR12_IMPORT_LOCK_BUSY',expected],[{table:true,shape:false},'CR12_STORAGE_INVALID',expected],[{tx:false},'CR12_TRANSACTION_UNVERIFIED',expected],[{row:null},'CR12_INCIDENT_CHANGED',expected],[{row:raw({pages:779})},'CR12_INCIDENT_CHANGED',expected]]){
  const f=fixture(opts);await assert.rejects(manageDeferral(f.db,{...args,mode:'apply',expected:plan}),{code});
  assert.ok(!f.calls.some(([s])=>/^(CREATE|INSERT)/.test(s)));assert.equal(f.calls.at(-1)[0],'ROLLBACK');
 }
});
test('existing approval cannot be replaced or renewed even after expiry; existing valid empty table reused',async()=>{
 for(const clock of [NOW,UNTIL]){
  const f=fixture({table:true,stored:approval(),clock});
  await assert.rejects(manageDeferral(f.db,args),{code:'CR12_APPROVAL_ALREADY_EXISTS'});
  assert.ok(!f.calls.some(([s])=>/^INSERT/.test(s)));
 }
 const f=fixture({table:true});
 const p=await manageDeferral(f.db,args);
 const r=await manageDeferral(f.db,{...args,mode:'apply',expected:p.plan_sha256});
 assert.equal(r.schema_changes,0);assert.equal(r.deferral_records_written,1);
});
test('post-insert fingerprint drift rolls back both approval and newly created schema',async()=>{
 const f=fixture({afterWriteDrift:true}),expected=planApproval(incident,args,NOW,true).plan_sha256;
 await assert.rejects(manageDeferral(f.db,{...args,mode:'apply',expected}),{code:'CR12_INCIDENT_CHANGED'});
 assert.equal(f.approval,null);assert.equal(f.table,false);assert.equal(f.calls.at(-1)[0],'ROLLBACK');
});
test('uncertain commit and failed rollback discard without claiming success or retrying',async()=>{
 const f=fixture({breakOn:'COMMIT'}),expected=planApproval(incident,args,NOW,true).plan_sha256;
 await assert.rejects(manageDeferral(f.db,{...args,mode:'apply',expected}),{code:'CR12_COMMIT_UNCERTAIN'});
 assert.deepEqual(f.released,[true]);assert.equal(f.calls.filter(([s])=>s==='COMMIT').length,1);
 const b=fixture({failRollback:true});await assert.rejects(manageDeferral(b.db,args),{code:'CR12_ROLLBACK_FAILED'});assert.deepEqual(b.released,[true]);
});
test('monitor deferral lookup is read-only, only exact target eligible, missing table and changed evidence fail closed',async()=>{
 const f=fixture({table:true,stored:approval()});
 assert.equal((await checkHeldProviderDeferral(f.client,raw())).active,true);
 assert.ok(!f.calls.some(([s])=>/^(INSERT|CREATE|UPDATE|DELETE)/.test(s)));
 const q=fixture();assert.equal((await checkHeldProviderDeferral(q.client,raw({lane:'donors'}))).status,'not_eligible');assert.equal(q.calls.length,0);
 assert.equal((await checkHeldProviderDeferral(q.client,raw())).status,'not_approved');
 const drift=fixture({table:true,stored:approval(),row:raw({updated_at:new Date(NOW)})});assert.equal((await checkHeldProviderDeferral(drift.client,raw())).status,'incident_changed');
 const expired=fixture({table:true,stored:approval(),clock:UNTIL});assert.equal((await checkHeldProviderDeferral(expired.client,raw())).status,'expired');
 const bad=fixture({table:true,tx:false,stored:approval()});await assert.rejects(checkHeldProviderDeferral(bad.client,raw()),{code:'CR12_TRANSACTION_UNVERIFIED'});
});
test('actual monitor preserves existing supersession, unresolved failure and expiry; other scope/new error still fatal',async()=>{
 const source=fs.readFileSync(new URL('../scripts/monitorResumableMoneyImports.mjs',import.meta.url),'utf8').replace(/^import .*;\n/gm,'');
 const cases=[
  {rows:[raw()],state:{active:true,status:'active',expires_at:UNTIL},alerts:0,lookups:1},
  {rows:[raw()],state:{active:false,status:'expired'},alerts:1,lookups:1},
  {rows:[raw(),raw({lane:'donors',scope_key:'other'})],state:{active:true,status:'active',expires_at:UNTIL},alerts:1,lookups:1},
  {rows:[raw({last_error:'DATABASE_FAILURE'})],state:{active:true,status:'active',expires_at:UNTIL},alerts:1,lookups:0},
  {rows:[raw({held_at:null})],state:{active:true,status:'active',expires_at:UNTIL},alerts:1,lookups:0}
 ];
 for(const t of cases){
  let result,lookups=0;
  const client={query:async sql=>({rows:sql.startsWith('SELECT c.lane')?t.rows:[]}),release(){}};
  const ctx=vm.createContext({checkHeldProviderDeferral:async()=>{lookups++;return t.state;},acknowledgedMoneyFailure:async()=>false,heldScopeWarning,
   moneyRefreshIntervals:()=>({}),moneyRefreshDecision:()=>({}),pool:{connect:async()=>client,end:async()=>{}},Date,process:{exitCode:0},console:{log:s=>result=JSON.parse(s),error(){}}});
  await vm.runInContext('(async()=>{'+source+'})()',ctx);
  assert.equal(result.alerts.length,t.alerts);assert.equal(ctx.process.exitCode,t.alerts?1:0);assert.equal(lookups,t.lookups);
  assert.equal(result.scopes[0].last_error,t.rows[0].last_error);
  if(t.state.active&&lookups){assert.equal(result.deferred_provider_failures[0].unresolved,true);assert.equal(result.deferred_provider_failures[0].coverage_complete,false);assert.ok(result.warnings.some(w=>w.includes('unresolved provider failure')));}
 }
});
test('invalid CLI flags fail before loading dotenv or DB modules',()=>{
 const p=spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/manageMoneyProviderFailureDeferralCR12.mjs',import.meta.url)),'--restart'],{encoding:'utf8'});
 assert.equal(p.status,1);assert.equal(JSON.parse(p.stdout).code,'CR12_INVALID_ARGUMENT');
});
