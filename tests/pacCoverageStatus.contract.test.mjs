import test from 'node:test';
import assert from 'node:assert/strict';
import {options,committeePage,receiptPage,receiptUrl} from '../services/pacCoverageProtocol.js';
import {runPacCoverage,commitStep} from '../services/pacCoverageWorker.js';
import {applyPacCoverage} from '../services/pacCoverageRead.js';
import {createFecHttpClient} from '../services/fecHttpClient.js';
import fs from 'node:fs';
const id='H6VA00123',committee='C00123456';
const row={sub_id:'4102120261614547819',committee_id:committee,contributor_committee_id:'C00999999',contributor_name:'Example Committee',line_number:'11C',contribution_receipt_amount:'10.25',contribution_receipt_date:'2026-01-01',two_year_transaction_period:2026};
const job=()=>({candidate_id:id,cycle:2026,scan_id:'11111111-1111-4111-8111-111111111111',phase:'committees',state:{},cutoff:'2026-12-07',pages:0,next_due_at:null,published_scan_id:null});
const page=rows=>({results:rows,pagination:{pages:rows.length?1:0,last_indexes:{last_index:row.sub_id,last_contribution_receipt_date:'2026-01-01'}}});
const discovery={results:[{committee_id:committee,candidate_ids:[id],designation:'P'}],pagination:{pages:1}};
function database(initial=job(),failPublish=false){
 let current=structuredClone(initial),records=new Map(),publications=[],history=[],snapshot;const calls=[];
 const client={release(){},async query(sql,values=[]){calls.push({sql,values});const q=sql.trim();
  if(q==='BEGIN'){snapshot=structuredClone({current,records:[...records],publications,history});return {rows:[]};}
  if(q==='ROLLBACK'){current=snapshot.current;records=new Map(snapshot.records);publications=snapshot.publications;history=snapshot.history;return {rows:[]};}
  if(q==='COMMIT')return {rows:[]};
  if(q.includes('pg_try_advisory_lock'))return {rows:[{acquired:true}]};
  if(q.includes('pg_advisory_unlock'))return {rows:[]};
  if(q.includes('to_regclass'))return {rows:[{name:'pac_coverage_version'}]};
  if(q==='SELECT version FROM pac_coverage_version WHERE version=1')return {rows:[{version:1}]};
  if(q.includes('FROM election_cycles'))return {rows:[{cycle_year:2026}]};
  if(q.startsWith('INSERT INTO pac_coverage_jobs'))return {rows:[]};
  if(q.startsWith('SELECT *,cutoff'))return {rows:current.next_due_at||values[2].includes(current.candidate_id+':'+current.cycle)?[]:[structuredClone(current)]};
  if(q.startsWith('SELECT scan_id'))return {rows:[{scan_id:current.scan_id,pages:current.pages,phase:current.phase}]};
  if(q.startsWith('SELECT digest'))return {rows:records.has(values[1])?[{digest:records.get(values[1]).digest}]:[]};
  if(q.startsWith('INSERT INTO pac_coverage_records')){if(!records.has(values[1]))records.set(values[1],{amount:values[5],digest:values[6]});return {rows:[]};}
  if(q.startsWith('UPDATE pac_coverage_jobs SET phase=$3')){current.phase=values[2];current.state=JSON.parse(values[3]);current.pages++;current.last_error=null;return {rows:[]};}
  if(q.startsWith('SELECT contributor_id'))return {rows:records.size?[{committee_id:'C00999999',committee_name:'Example Committee',amount:'10.25',transactions:'1'}]:[]};
  if(q.startsWith('INSERT INTO pac_coverage_publications')){if(failPublish)throw Error('fixture publication failure');publications.push(JSON.parse(values[4]));return {rows:[]};}
  if(q.startsWith("UPDATE pac_coverage_jobs SET phase='finished'")){current.phase='finished';current.published_scan_id=current.scan_id;current.next_due_at='future';return {rows:[]};}
  if(q.startsWith('UPDATE pac_coverage_jobs SET last_error')){current.last_error=values[2];current.next_due_at=values[3];return {rows:[]};}
  throw Error('Unexpected fixture query: '+q);
 }};
 return {pool:{connect:async()=>client},client,get current(){return current;},get records(){return records;},get publications(){return publications;},calls};
}
function provider(){let requests=0;return {get count(){return requests;},async fetch(address){requests++;const url=new URL(address);const payload=url.pathname.includes('/candidate/')?discovery:url.searchParams.has('last_index')?page([]):page([row]);return {ok:true,status:200,headers:{get:()=>null},text:async()=>JSON.stringify(payload)};}};}
function fast(args){let clock=0;return createFecHttpClient({...args,now:()=>clock,sleep:async ms=>{clock+=ms;}});}
const config={cycles:[2026],ids:[id],pages:20,requests:40};
async function run(db,p,extra={}){const previous=process.env.FEC_API_KEY;process.env.FEC_API_KEY='fixture-secret';try{return await runPacCoverage(db.pool,{...config,...extra},{fetchImpl:p.fetch.bind(p),createClient:fast});}finally{if(previous===undefined)delete process.env.FEC_API_KEY;else process.env.FEC_API_KEY=previous;}}


import {classifyPacIssue,PAC_JOB_SELECTION_SQL,PAC_MONITOR_SQL} from '../services/pacCoverageStatus.js';
test('no qualifying committee is visible as unknown, rechecked weekly, without publishing or resetting',async()=>{
 const initial=job();initial.published_scan_id='prior';const db=database(initial);
 const p={fetch:async()=>({ok:true,status:200,headers:{get:()=>null},text:async()=>JSON.stringify({results:[{committee_id:committee,candidate_ids:[id],designation:'J'}],pagination:{pages:1}})})};
 const before=Date.now();const result=await run(db,p);
 assert.equal(result.ok,true);assert.equal(result.errors.length,0);assert.equal(result.warnings[0].status,'no_qualifying_committee');
 assert.equal(db.current.pages,0);assert.equal(db.current.scan_id,initial.scan_id);assert.equal(db.current.published_scan_id,'prior');assert.equal(db.publications.length,0);
 assert.ok(Date.parse(db.current.next_due_at)>=before+7*86400000);
});
test('ambiguous attribution stays blocked and visible without publishing receipts',async()=>{
 const db=database();const p={fetch:async()=>({ok:true,status:200,headers:{get:()=>null},text:async()=>JSON.stringify({...discovery,results:[{committee_id:committee,designation:'A',candidate_ids:[id,'S2AZ00141']}]})})};
 const result=await run(db,p);assert.equal(result.ok,true);assert.equal(result.warnings[0].status,'attribution_review_required');assert.equal(db.current.pages,0);assert.equal(db.publications.length,0);
 assert.match(PAC_JOB_SELECTION_SQL,/COALESCE\(last_error,''\) NOT IN \('PAC_AMBIGUOUS_COMMITTEE_LINK','PAC_COMMITTEE_LINK_REQUIRES_REVIEW'\)/);
});
test('unknown failures remain errors and preserve hourly backoff',()=>{
 assert.deepEqual(classifyPacIssue('FEC_RATE_LIMIT'),{expected:false,status:'failed',retryMs:3600000});
});
test('reader classifies existing error codes without migration and preserves prior publications',async()=>{
 const states=[['PAC_NO_LINKED_AUTHORIZED_COMMITTEES','no_qualifying_committee'],['PAC_AMBIGUOUS_COMMITTEE_LINK','attribution_review_required'],['PAC_COMMITTEE_LINK_REQUIRES_REVIEW','attribution_review_required'],['FEC_RATE_LIMIT','failed'],[null,'queued']];
 for(const [error,status] of states){
  const pool={query:async sql=>sql.includes('to_regclass')?{rows:[{name:'present'}]}:sql.includes('SELECT version')?{rows:[{version:1}]}:{rows:[{candidate_id:id,phase:'committees',pages:0,last_error:error,receipts:[{amount:'15.00'}],published_at:new Date().toISOString(),next_due_at:'2027-01-01'}]}};
  const [row]=await applyPacCoverage(pool,[{candidate_id:id,pac_contributions:[]}],2026);
  assert.equal(row.pac_coverage.status,status);assert.equal(row.pac_contributions[0].amount,'15.00');assert.equal(row.pac_coverage.last_error,error);
  if(error)assert.equal(row.pac_coverage.refresh_in_progress,false);
 }
});
test('cycle scheduling orders persisted cycle activity before within-cycle resume priority',()=>{
 const sql=PAC_JOB_SELECTION_SQL;
 assert.match(sql,/MAX\(activity.updated_at\).*activity.cycle=j.cycle/s);
 assert.ok(sql.indexOf('MAX(activity.updated_at)')<sql.indexOf("(phase<>'finished' AND pages>0)"));
 assert.match(sql,/cycle=ANY\(\$1::int\[\]\)/);
 assert.match(sql,/next_due_at IS NULL OR next_due_at<=now\(\)/);
});
test('monitor partitions unstarted, saved progress, limitations and genuine failures',()=>{
 assert.match(PAC_MONITOR_SQL,/pages=0 AND last_error IS NULL/);
 assert.match(PAC_MONITOR_SQL,/pages>0 AND last_error IS NULL/);
 assert.match(PAC_MONITOR_SQL,/AS no_qualifying_committee/);assert.match(PAC_MONITOR_SQL,/AS attribution_review_required/);
 assert.match(PAC_MONITOR_SQL,/last_error NOT IN/);
 assert.doesNotMatch(PAC_MONITOR_SQL,/UPDATE|DELETE|INSERT/);
});
