import {test} from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {repositoryDependencies,buildAudit,options as auditOptions,SQL} from '../scripts/contact-enrichment/coverage5b.mjs';
import {loadBaseline,monitorSnapshot,rowsHash,sha} from '../scripts/contact-enrichment/monitor5d1.mjs';
import {options,offlineBaseline,nameKey,hostKey,phoneKey,emailKey,scanSignals,integritySnapshot,run,PRIOR_MONITOR_SHA256,MAX_PAIR_INCIDENCES} from '../scripts/contact-enrichment/monitor5d2.mjs';

import {options as reviewOptions,offlineBaseline as reviewBaseline,classifyUrl,contextCues,reviewSnapshot,run as reviewRun,PRIOR_INTEGRITY_SHA256,PAGE_SIZE,scanReview} from '../scripts/contact-enrichment/monitor5d3.mjs';

import {options as healthOptions,offlineBaseline as healthBaseline,consolidateSnapshot,processExit,envelope,persistReport,reportPath,run as healthRun,PRODUCTION_PINS,PRIOR_WEBSITE_PROVENANCE_SHA256,PRIOR_QUEUE_SHA256} from '../scripts/contact-enrichment/monitor5d4.mjs';

import {options as scheduledOptions,offlineBaseline as scheduledBaseline,observation,failureObservation,transition,makeRecord,validateRecord,initHistory,checkHistory,append,scheduled,recentHistory,historyConnectionString,historyCatalogDiagnostics,SCHEMA_COMPATIBILITY_PATCH,HISTORY_SQL,PRIOR_OPERATIONAL_SHA256,ESCALATE_AFTER,STALE_AFTER_HOURS} from '../scripts/contact-enrichment/monitor5d5.mjs';

const deps=repositoryDependencies(),production=loadBaseline(),day='2026-12-23T12:00:00.000Z',SOURCE='sourced_company_directory';
const C=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'];
const mk=(id,props={})=>({id,external_id:'manual:'+id,source:'manual',name:null,vendor_name:null,website:null,email:null,phone:null,...props});
const rows=[
 ...deps.items.map(({profile:p},i)=>({id:i+3,external_id:p.external_id,source:deps.config.source,
  name:p.name,vendor_name:p.name,website:p.website,phone:p.phone,email:p.email,category:p.category??'Political services',
  notes_text:JSON.stringify({directory_profile:p.external_id,source_url:p.source_url,field_sources:p.field_sources,
   contact_delivery_verified:false,fec_identity_status:'not_linked',entity_type:p.entity_type,committee_id:p.committee_id,identity_basis:p.identity_basis,
   identity_source_url:p.identity_source_url,contact_purpose:p.contact_purpose}),updated:'fixture',version:'1'})),
 mk(1,{name:'Excluded private record',website:'https://fixture.internal/private-secret',phone:'212-555-9999',email:'excluded-private@example.com'}),
 mk(2,{name:'Different excluded private record',website:'https://fixture.local/private-secret',phone:'212-555-9998',email:'excluded-private2@example.com'})
];
const a=buildAudit(deps,rows,auditOptions(['--summary']));
const coverage=c=>Object.fromEntries(Object.keys(production.coverage).map(k=>[k,k==='at_least_one'?c.total-c.neither:c[k]]));
const b={...structuredClone(production),inventory_sha256:a.inventory_sha256,all_scanned_rows_sha256:rowsHash(rows),coverage:coverage(a.coverage),
 by_category:Object.fromEntries(Object.entries(a.by_category).map(([k,v])=>[k,coverage(v)])),
 by_cohort:Object.fromEntries(Object.entries(a.by_cohort).map(([k,v])=>[k,coverage(v)])),
 quality:Object.fromEntries(Object.keys(production.quality).map(k=>[k,k==='shared_phone_groups'?a.shared_contact_groups.phone:k==='shared_email_groups'?a.shared_contact_groups.email:a.coverage[k]]))};
const fixtureMonitor=monitorSnapshot(deps,rows,b,day);
assert.equal(fixtureMonitor.status,'baseline_healthy');
const expected=fixtureMonitor.monitor_sha256;
const inspect=(r=rows,now=day,prior=expected)=>integritySnapshot(deps,r,b,now,prior);
const has=(r,code)=>r.alerts.some(x=>x.code===code);
function client({initial=rows,columns=C,failAt=null,rollbackFailure=false}={}){
 return {calls:[],async query(sql){
  this.calls.push(sql);assert.ok(Object.values(SQL).includes(sql),'Unexpected SQL');
  if(sql===SQL.rollback&&rollbackFailure)throw Error('private rollback failure');
  if(sql===failAt)throw Error('private query failure');
  if(sql===SQL.schema)return {rows:columns.map(column_name=>({column_name}))};
  if(sql===SQL.inventory)return {rows:structuredClone(initial)};
  return {};
 }};
}


const prior=inspect(),expectedIntegrity=prior.integrity_monitor_sha256;
const review=(r=rows,opts=reviewOptions([]),time=day,pin=expectedIntegrity)=>reviewSnapshot(deps,r,b,time,expected,pin,opts);
const changed=(id,fn)=>rows.map(r=>String(r.id)===String(id)?fn(structuredClone(r)):r);
const updateNotes=(r,fn)=>{const n=JSON.parse(r.notes_text);fn(n);return {...r,notes_text:JSON.stringify(n)};};

const fixtureReview=review();
const pins={monitor:expected,integrity:expectedIntegrity,website_provenance:fixtureReview.website_provenance_monitor_sha256,queue:fixtureReview.review_queue.queue_sha256};
const health=(r=rows,p=pins,now=day)=>consolidateSnapshot(deps,r,b,now,p);
const safeTemp=()=>fs.mkdtempSync(path.join(fs.realpathSync(tmpdir()),'vs-d4-test-'));

const fixtureHealth=health(),pin=fixtureHealth.operational_health_sha256;
const known=()=>observation(fixtureHealth,pin);
const changedHealth=()=>health(changed(1,x=>({...x,website:'https://different.internal/'})));
const drift=()=>observation(changedHealth(),pin);
const failure=()=>failureObservation(new Error('private connection string password'));
const t=(n)=>new Date(Date.parse(day)+n*1000).toISOString();
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const initialGate={server_version_num:170006,relkind:'r',relpersistence:'p',relrowsecurity:false,relforcerowsecurity:false,relispartition:false,
 columns:[{name:'run_seq',type:'bigint',not_null:true,has_default:false,generated:'',identity:''},{name:'payload',type:'jsonb',not_null:true,has_default:false,generated:'',identity:''}],
 triggers:0,rules:0,inheritance:0,constraints:1,primary_keys:1,not_null_run_seq:0,not_null_payload:0,indexes:1,valid_primary_indexes:1};
const pg18Gate={...initialGate,server_version_num:180007,constraints:3,not_null_run_seq:1,not_null_payload:1};
function historyClient({schema=true,operational=false,gate=initialGate,overlap=false,failAt=null,rollbackFailure=false,rows=[]}={}){
 return {calls:[],schema,rows:structuredClone(rows),locked:false,staged:null,async query(sql,args=[]){
  assert.ok(Object.values(HISTORY_SQL).includes(sql),'unexpected SQL');this.calls.push({sql,args});
  if(sql===HISTORY_SQL.rollback&&rollbackFailure)throw Error('private rollback error');
  if(sql===failAt)throw Error('private SQL error');
  if(sql===HISTORY_SQL.begin||sql===HISTORY_SQL.readBegin){this.staged={schema:this.schema,rows:structuredClone(this.rows),read:sql===HISTORY_SQL.readBegin};return {};}
  if(sql===HISTORY_SQL.commit){this.schema=this.staged.schema;this.rows=this.staged.rows;this.staged=null;return {};}
  if(sql===HISTORY_SQL.rollback){this.staged=null;return {};}
  if(sql===HISTORY_SQL.guard)return {rows:[{operational_tables_present:operational}]};
  if(sql===HISTORY_SQL.schemaExists)return {rows:[{present:this.staged.schema}]};
  if(sql===HISTORY_SQL.createSchema){assert.equal(this.staged.read,false);this.staged.schema=true;return {};}
  if(sql===HISTORY_SQL.createTable){assert.equal(this.staged.read,false);return {};}
  if(sql===HISTORY_SQL.gate)return {rows:this.staged.schema?[structuredClone(gate)]:[]};
  if(sql===HISTORY_SQL.lock){this.locked=!overlap;return {rows:[{acquired:!overlap}]};}
  if(sql===HISTORY_SQL.unlock){const released=this.locked;this.locked=false;return {rows:[{released}]};}
  if(sql===HISTORY_SQL.recent)return {rows:[...this.staged.rows].sort((a,b)=>Number(b.run_seq)-Number(a.run_seq)).slice(0,args[0])};
  if(sql===HISTORY_SQL.insert){
   assert.equal(this.staged.read,false);assert.ok(this.locked||!overlap);
   const [run_seq,serialized]=args;const payload=JSON.parse(serialized);
   assert.equal(typeof run_seq,'string');this.staged.rows.push({run_seq,payload});
   return {rowCount:1,rows:[{run_seq}]};
  }
  return {};
 }};
}
const sqls=c=>c.calls.map(x=>x.sql);
const rec=(prev,o,n)=>makeRecord(prev,o,t(n),id(n));
test('production pin, baseline and recommended schedule are immutable offline',()=>{
 const r=scheduledBaseline(production);assert.equal(PRIOR_OPERATIONAL_SHA256,'95a84aa5aee50aca839bf93c279a7e03b926f10bc3a60b350ea7af12d332ec76');
 assert.equal(r.expected_resources,1000);assert.equal(r.baseline_coverage.at_least_one,938);
 assert.equal(r.vendor_database_connections,0);assert.equal(r.history_database_connections,0);assert.equal(r.history_rows_inserted,0);
 assert.equal(r.policy.schedule_recommendation_utc,'15 12 * * *');assert.equal(r.policy.schedule_installed,false);
});
test('options require explicit run or two explicit schema-init flags; default is preview',()=>{
 assert.deepEqual(scheduledOptions([]),{mode:'preview'});assert.equal(scheduledOptions(['--run']).mode,'run');
 assert.deepEqual(scheduledOptions(['--history=20']),{mode:'history',limit:20});
 assert.equal(scheduledOptions(['--init-history','--confirm-history-init']).mode,'init-history');
 for(const a of [['--apply'],['--run','--preview'],['--history=0'],['--history=101'],['--history=01'],['--init-history'],['--confirm-history-init'],['--delete'],['--rebaseline'],['--cron'],['--ignore-warnings']])assert.throws(()=>scheduledOptions(a),/UNSUPPORTED_OPERATION/);
});
test('exact known warnings form one ledger incident without hiding review status',()=>{
 const o=known();assert.equal(o.known_exception_only,true);assert.equal(o.monitor_status,'known_excluded_review_required');
 assert.equal(o.scheduled_exit_code,0);assert.equal(o.strict_exit_code,2);assert.equal(o.severity,'warning');
 assert.equal(o.observed_incidents.length,1);assert.equal(o.observed_incidents[0].code,'EXCLUDED_WEBSITE_REVIEW');
 assert.deepEqual(o.summary.upstream_alert_counts,{critical:0,warning:2});
});
test('operational digest pin mismatch with healthy baseline is critical even if prior cron tolerates',()=>{
 const o=observation(fixtureHealth,'0'.repeat(64));assert.equal(o.known_exception_only,false);
 assert.equal(o.scheduled_exit_code,2);assert.equal(o.severity,'critical');assert.ok(o.observed_incidents.some(x=>x.code==='PRIOR_OPERATIONAL_PIN_MISMATCH'));
});
test('changed snapshot cannot be tolerated even with unchanged queue counts',()=>{
 const o=drift();assert.equal(o.known_exception_only,false);assert.equal(o.scheduled_exit_code,2);assert.equal(o.summary.excluded_review_rows,2);
 assert.ok(o.observed_incidents.some(x=>x.code==='SCANNED_ROWS_FINGERPRINT_DRIFT'));
});
test('tampered or incomplete operational report becomes sanitized execution failure',()=>{
 const bad=structuredClone(fixtureHealth);bad.resources_preserved=999;const o=observation(bad,pin);
 assert.equal(o.monitor_status,'monitor_failed');assert.equal(o.scheduled_exit_code,1);assert.equal(o.observed_incidents[0].code,'INVALID_OPERATIONAL_REPORT');
 assert.equal(failure().observed_incidents[0].code,'VENDOR_MONITOR_EXECUTION_FAILED');assert.ok(!JSON.stringify(failure()).includes('password'));
});
test('known repeated observation deduplicates event and never escalates',()=>{
 let r=null;for(let n=1;n<=6;n++){r=rec(r,known(),n);assert.equal(r.effective_severity,'warning');assert.equal(r.active_incidents.length,1);assert.equal(r.active_incidents[0].escalated,false);}
 assert.equal(r.active_incidents[0].occurrences,6);assert.equal(r.incident_events.length,0);assert.equal(r.repeat_observations_suppressed,1);
 assert.equal(r.scheduled_exit_code,0);
});
test('unexpected warning repeats escalate exactly on third consecutive complete observation',()=>{
 const o=drift();let r=rec(null,o,1);assert.ok(r.incident_events.some(e=>e.kind==='opened'));
 r=rec(r,o,2);assert.equal(r.incident_events.length,0);assert.equal(r.effective_severity,'warning');
 r=rec(r,o,3);assert.equal(r.effective_severity,'critical');assert.ok(r.incident_events.some(e=>e.kind==='escalated'));assert.equal(r.scheduled_exit_code,2);
 r=rec(r,o,4);assert.equal(r.incident_events.length,0);assert.equal(r.effective_severity,'critical');assert.equal(ESCALATE_AFTER,3);
});
test('changed details reset consecutive warning observations and emit changed event',()=>{
 const o=drift(),first=rec(null,o,1),changed=structuredClone(o);changed.observed_incidents[0].detail_sha256='f'.repeat(64);
 const r=rec(first,changed,2);assert.ok(r.incident_events.some(e=>e.kind==='changed'));
 assert.equal(r.active_incidents.find(x=>x.incident_id===changed.observed_incidents[0].incident_id).consecutive_complete_observations,1);
});
test('execution failure does not resolve previous warnings; later complete observation reports absent failure',()=>{
 const first=rec(null,known(),1),failed=rec(first,failure(),2);
 assert.equal(failed.scheduled_exit_code,1);assert.equal(failed.effective_severity,'critical');
 assert.equal(failed.active_incidents.find(x=>x.code==='EXCLUDED_WEBSITE_REVIEW').observation_state,'unconfirmed');
 assert.ok(!failed.incident_events.some(e=>e.kind==='not_observed_in_complete_scan'));
 const recovered=rec(failed,known(),3);
 assert.equal(recovered.scheduled_exit_code,0);assert.equal(recovered.active_incidents.length,1);
 assert.ok(recovered.incident_events.some(e=>e.code==='VENDOR_MONITOR_EXECUTION_FAILED'&&e.kind==='not_observed_in_complete_scan'));
});
test('incomplete scan does not clear previous incident or advance warning streak',()=>{
 const first=rec(null,drift(),1),partial=health(rows.slice(1));
 const r=rec(first,observation(partial,pin),2);assert.equal(r.observation.analysis_complete,false);
 assert.ok(r.active_incidents.some(x=>x.observation_state==='unconfirmed'&&x.consecutive_complete_observations===0));
 assert.ok(!r.incident_events.some(e=>e.kind==='not_observed_in_complete_scan'));
});
test('history record hashes, sequence and prior links validate; tampering fails',()=>{
 const r1=rec(null,known(),1),r2=rec(r1,known(),2);assert.equal(r2.sequence,2);assert.equal(r2.previous_record_sha256,r1.record_sha256);
 assert.deepEqual(validateRecord(r2),r2);
 const corrupt=structuredClone(r2);corrupt.active_incidents[0].occurrences=500;assert.throws(()=>validateRecord(corrupt),/HISTORY_DIGEST_MISMATCH/);
 const extra=structuredClone(r2);extra.observation.summary.email_address='private';assert.throws(()=>validateRecord(extra),/INVALID_HISTORY_RECORD/);
});
test('history clock regression fails closed',()=>{
 const r=rec(null,known(),2);assert.throws(()=>rec(r,known(),1),/HISTORY_CLOCK_REGRESSION/);
});
test('history output retains only aggregate counts, fixed codes and digests',()=>{
 const r=rec(null,known(),1),s=JSON.stringify(r);
 for(const x of ['private-secret','fixture.internal','excluded-private@example.com','Excluded private record','"row_id"','"notes_text"','"external_id"'])assert.ok(!s.includes(x),x);
});
test('history connection is explicit and never falls back to primary database URL',()=>{
 assert.throws(()=>historyConnectionString({DATABASE_URL:'postgres://example/db'}),/HISTORY_DATABASE_URL_REQUIRED_OR_NOT_DISTINCT/);
 assert.throws(()=>historyConnectionString({DATABASE_URL:'postgres://example/db',VENDOR_MONITOR_HISTORY_DATABASE_URL:'postgres://example/db'}),/HISTORY_DATABASE_URL_REQUIRED_OR_NOT_DISTINCT/);
 assert.throws(()=>historyConnectionString({VENDOR_MONITOR_HISTORY_DATABASE_URL:'http://secret/data'}),/INVALID_HISTORY_DATABASE_URL/);
 assert.equal(historyConnectionString({VENDOR_MONITOR_HISTORY_DATABASE_URL:'postgresql://fixture/history'}),'postgresql://fixture/history');
});
test('history schema init is explicit, transactional and idempotent',async()=>{
 const c=historyClient({schema:false});assert.deepEqual(await initHistory(c),{schema_created:true});
 assert.ok(sqls(c).includes(HISTORY_SQL.createSchema));assert.ok(sqls(c).includes(HISTORY_SQL.createTable));assert.equal(sqls(c).at(-1),HISTORY_SQL.commit);
 c.calls=[];assert.deepEqual(await initHistory(c),{schema_created:false});assert.ok(!sqls(c).includes(HISTORY_SQL.createSchema));
});
test('history schema initialization refuses operational database before any DDL',async()=>{
 const c=historyClient({schema:false,operational:true});await assert.rejects(initHistory(c),/HISTORY_DATABASE_NOT_ISOLATED/);
 assert.ok(!sqls(c).includes(HISTORY_SQL.createSchema));assert.equal(sqls(c).at(-1),HISTORY_SQL.rollback);
});
test('read-only schema check has no inserts, DDL, or commit',async()=>{
 const c=historyClient();assert.deepEqual(await checkHistory(c),{schema_compatible:true});
 assert.equal(sqls(c)[0],HISTORY_SQL.readBegin);assert.equal(sqls(c).at(-1),HISTORY_SQL.rollback);assert.ok(!sqls(c).includes(HISTORY_SQL.insert));
});
test('unsafe table trigger, unexpected columns or absent schema fail closed',async()=>{
 for(const c of [historyClient({gate:{...initialGate,triggers:1}}),historyClient({gate:{...initialGate,columns:[]}}),historyClient({schema:false})]){
  await assert.rejects(checkHistory(c),/HISTORY_SCHEMA_MISSING_OR_UNSAFE/);assert.equal(sqls(c).at(-1),HISTORY_SQL.rollback);}
});
test('scheduled run appends exactly one row; next identical run deduplicates incident',async()=>{
 const c=historyClient();const first=await scheduled(c,async()=>known(),()=>t(1),()=>id(1));
 assert.equal(first.sequence,1);assert.equal(c.rows.length,1);assert.equal(c.locked,false);
 const second=await scheduled(c,async()=>known(),()=>t(2),()=>id(2));
 assert.equal(second.sequence,2);assert.equal(second.previous_record_sha256,first.record_sha256);assert.equal(second.incident_events.length,0);
 assert.equal(c.rows.length,2);assert.equal(sqls(c).filter(x=>x===HISTORY_SQL.insert).length,2);
});
test('overlap rejects before vendor observer or history append runs',async()=>{
 const c=historyClient({overlap:true});let calls=0;
 await assert.rejects(scheduled(c,async()=>{calls++;return known();}),/MONITOR_ALREADY_RUNNING/);assert.equal(calls,0);assert.equal(c.rows.length,0);
});
test('missing/unsafe history schema prevents vendor scan',async()=>{
 const c=historyClient({schema:false});let calls=0;await assert.rejects(scheduled(c,async()=>{calls++;return known();}),/HISTORY_SCHEMA_MISSING_OR_UNSAFE/);
 assert.equal(calls,0);assert.equal(c.rows.length,0);
});
test('vendor failure is recorded as critical with nonzero exit and no secret error text',async()=>{
 const c=historyClient(),r=await scheduled(c,async()=>{throw Error('secret DSN');},()=>t(1),()=>id(1));
 assert.equal(c.rows.length,1);assert.equal(r.scheduled_exit_code,1);assert.equal(r.effective_severity,'critical');
 assert.ok(!JSON.stringify(r).includes('secret DSN'));assert.equal(c.locked,false);
});
test('history insertion failure rolls back, unlocks and never retries',async()=>{
 const c=historyClient({failAt:HISTORY_SQL.insert});await assert.rejects(scheduled(c,async()=>known(),()=>t(1),()=>id(1)),/HISTORY_WRITE_FAILED/);
 assert.equal(c.rows.length,0);assert.equal(c.locked,false);assert.equal(sqls(c).filter(x=>x===HISTORY_SQL.insert).length,1);
});
test('unconfirmed commit fails closed and never repeats append',async()=>{
 const c=historyClient({failAt:HISTORY_SQL.commit});await assert.rejects(scheduled(c,async()=>known(),()=>t(1),()=>id(1)),/HISTORY_COMMIT_UNCONFIRMED/);
 assert.equal(sqls(c).filter(x=>x===HISTORY_SQL.insert).length,1);assert.equal(c.locked,false);
});
test('history rollback failure is explicit, not successful monitor result',async()=>{
 const c=historyClient({rollbackFailure:true});await assert.rejects(checkHistory(c),/HISTORY_ROLLBACK_UNCONFIRMED/);
});
test('append rejects tampered prior or missing adjacent ledger record',async()=>{
 const r1=rec(null,known(),1),r2=rec(r1,known(),2);
 const c=historyClient({rows:[{run_seq:'2',payload:r2}]});await assert.rejects(scheduled(c,async()=>known(),()=>t(3),()=>id(3)),/HISTORY_CHAIN_MISMATCH/);
 const corrupt=structuredClone(r1);corrupt.observation.summary.resources=2;
 const d=historyClient({rows:[{run_seq:'1',payload:corrupt}]});await assert.rejects(scheduled(d,async()=>known(),()=>t(2),()=>id(2)),/HISTORY_DIGEST_MISMATCH/);
});
test('history listing verifies chain and only exposes latest active incidents plus bounded summaries',async()=>{
 const c=historyClient();await scheduled(c,async()=>known(),()=>t(1),()=>id(1));await scheduled(c,async()=>known(),()=>t(2),()=>id(2));
 const r=await recentHistory(c,10,t(3));assert.equal(r.status,'history_current');assert.equal(r.latest_sequence,2);assert.equal(r.checked_adjacent_links,1);
 assert.equal(r.runs.length,2);assert.equal(r.latest_active_incidents.length,1);assert.equal(r.stale,false);
 assert.equal(sqls(c).at(-1),HISTORY_SQL.rollback);
});
test('empty history and last run older than threshold signal stale, not healthy',async()=>{
 const c=historyClient(),empty=await recentHistory(c,10,t(1));assert.equal(empty.stale,true);
 await scheduled(c,async()=>known(),()=>t(1),()=>id(1));
 const later=new Date(Date.parse(t(1))+(STALE_AFTER_HOURS+1)*3600000).toISOString();
 const r=await recentHistory(c,10,later);assert.equal(r.stale,true);assert.equal(r.status,'history_stale_or_empty');
});
test('history list detects broken checksum chain and bounds page size',async()=>{
 const first=rec(null,known(),1),second=rec(first,known(),2);const unlinked=structuredClone(second);unlinked.previous_record_sha256='a'.repeat(64);
 const {record_sha256:unused,...body}=unlinked;unlinked.record_sha256=sha(body);
 const c=historyClient({rows:[{run_seq:'1',payload:first},{run_seq:'2',payload:unlinked}]});
 await assert.rejects(recentHistory(c,20,t(3)),/HISTORY_CHAIN_MISMATCH/);await assert.rejects(recentHistory(c,101,t(3)),/INVALID_HISTORY_LIMIT/);
});


test('5D.5.1 exact PostgreSQL 18.7 catalog accepts both explicit column NOT NULL constraints',async()=>{
 const c=historyClient({schema:false,gate:pg18Gate});
 assert.equal(SCHEMA_COMPATIBILITY_PATCH,'5D.5.1');
 assert.equal(historyCatalogDiagnostics([pg18Gate]).schema_compatible,true);
 assert.deepEqual(await initHistory(c),{schema_created:true});
 assert.deepEqual(await checkHistory(c),{schema_compatible:true});
 assert.deepEqual(await initHistory(c),{schema_created:false});
 assert.ok(HISTORY_SQL.createTable.includes('run_seq bigint NOT NULL PRIMARY KEY'));
});
test('5D.5.1 legacy PostgreSQL 12–17 catalog remains supported',async()=>{
 for(const server_version_num of [120000,140015,160005,170006]){
  const g={...initialGate,server_version_num};
  assert.equal(historyCatalogDiagnostics([g]).schema_compatible,true);
  assert.deepEqual(await checkHistory(historyClient({gate:g})),{schema_compatible:true});
 }
});
test('5D.5.1 rejects unexpected extra constraints, missing, invalid or unenforced NOT NULL entries',async()=>{
 const cases=[{...pg18Gate,constraints:4},{...pg18Gate,constraints:2,not_null_payload:0},
  {...pg18Gate,not_null_run_seq:0},{...pg18Gate,not_null_payload:2},{...pg18Gate,primary_keys:0},
  {...pg18Gate,constraints:1,not_null_run_seq:0,not_null_payload:0}];
 for(const gate of cases){
  const c=historyClient({schema:false,gate});
  await assert.rejects(initHistory(c),e=>e.code==='HISTORY_SCHEMA_MISSING_OR_UNSAFE'&&e.catalog_diagnostic.constraints_match===false);
  assert.equal(c.schema,false);assert.equal(sqls(c).at(-1),HISTORY_SQL.rollback);
 }
});
test('5D.5.1 rejects unknown server version and mismatched version/layout',()=>{
 for(const g of [{...pg18Gate,server_version_num:190001},{...pg18Gate,server_version_num:null},
  {...pg18Gate,server_version_num:170006},{...initialGate,server_version_num:180007}]){
  assert.equal(historyCatalogDiagnostics([g]).schema_compatible,false);
 }
 assert.equal(historyCatalogDiagnostics([]).schema_compatible,false);
});
test('5D.5.1 PG18 checks triggers, rules, indexes, partitions, inheritance, RLS and durable table persistence',async()=>{
 for(const change of [{triggers:1},{rules:1},{indexes:2},{valid_primary_indexes:0},{inheritance:1},{relispartition:true},
  {relrowsecurity:true},{relforcerowsecurity:true},{relpersistence:'u'},{relpersistence:'t'},{relkind:'v'},{columns:[]}]){
  await assert.rejects(checkHistory(historyClient({gate:{...pg18Gate,...change}})),/HISTORY_SCHEMA_MISSING_OR_UNSAFE/);
 }
});
test('5D.5.1 diagnostic outputs only catalog counts and fixed checks, not unexpected column names',async()=>{
 const g={...pg18Gate,columns:[{name:'private_secret_catalog_name'}]};
 const c=historyClient({gate:g});
 await assert.rejects(checkHistory(c),e=>e.code==='HISTORY_SCHEMA_MISSING_OR_UNSAFE'&&e.catalog_diagnostic.columns_match===false&&
  !JSON.stringify(e.catalog_diagnostic).includes('private_secret'));
});
test('5D.5.1 verifies schema during append on PostgreSQL 18.7 and preserves known warning behavior',async()=>{
 const c=historyClient({gate:pg18Gate});
 const record=await scheduled(c,async()=>known(),()=>t(1),()=>id(1));
 assert.equal(record.scheduled_exit_code,0);assert.equal(record.sequence,1);assert.equal(c.rows.length,1);
 assert.equal(record.active_incidents[0].known_exception,true);
 assert.equal((await recentHistory(c,10,t(2))).latest_sequence,1);
});
test('5D.5.1 unsafe PG18 catalog cannot invoke the live observer or append',async()=>{
 const c=historyClient({gate:{...pg18Gate,constraints:4}});
 let calls=0;
 await assert.rejects(scheduled(c,async()=>{calls++;return known();}),/HISTORY_SCHEMA_MISSING_OR_UNSAFE/);
 assert.equal(calls,0);assert.equal(c.rows.length,0);
});
