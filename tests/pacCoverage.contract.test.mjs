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

test('CLI limits are explicit, preview is default and restart requires selected identities',()=>{
 assert.equal(options([]).apply,false);assert.equal(options(['--pages=2','--requests=3']).pages,2);
 for(const bad of [['--cycle=2026'],['--requests=101'],['--ids=P40000001'],['--cycles=2027'],['--restart']])assert.throws(()=>options(bad));
 assert.equal(options(['--ids='+id,'--restart']).restart,true);
});
test('committee discovery validates candidate links and keeps every linked authorized committee',()=>{
 assert.throws(()=>committeePage(job(),{...discovery,results:[{committee_id:committee,candidate_ids:['H6TX00123'],designation:'P'}]}),{code:'PAC_COMMITTEE_LINK_REQUIRES_REVIEW'});
 assert.equal(committeePage(job(),{results:Array.from({length:5},(_,i)=>({committee_id:'C0000000'+i,candidate_ids:[id],designation:'A'})),pagination:{pages:1}}).committees.length,5);
});
test('receipt query pins cycle, committee, line and cutoff; identifiers and amounts remain exact',()=>{
 const j={...job(),phase:'receipts',state:{committees:[committee],committeeIndex:0,cursor:{}}};
 const url=receiptUrl(j,'secret');assert.equal(url.searchParams.get('line_number'),'F3-11C');assert.equal(url.searchParams.get('max_date'),j.cutoff);assert.equal(url.searchParams.get('two_year_transaction_period'),'2026');
 const result=receiptPage(j,page([row]));assert.equal(result.records[0].id,row.sub_id);assert.equal(result.records[0].amount,'10.25');
 assert.equal(receiptPage(j,page([{...row,memoed_subtotal:true}])).records.length,0);
 assert.throws(()=>receiptPage(j,page([{...row,committee_id:'C00000001'}])),{code:'PROVIDER_SCOPE_MISMATCH'});
});
test('budget pauses safely, next invocation resumes cursor and publication only follows terminal page',async()=>{
 const db=database(),p=provider();let result=await run(db,p,{pages:2});assert.equal(result.published,0);assert.equal(db.current.pages,2);assert.equal(db.records.size,1);assert.equal(db.current.state.cursor.last_index,row.sub_id);
 const priorCount=p.count;result=await run(db,p);assert.equal(result.published,1);assert.equal(db.current.phase,'finished');assert.equal(db.records.size,1);assert.equal(p.count-priorCount,1);assert.equal(db.publications[0][0].amount,'10.25');
});
test('request budget includes provider calls and stops without advancing an unrequested page',async()=>{
 const db=database(),p=provider();const result=await run(db,p,{requests:1});assert.equal(p.count,1);assert.equal(result.provider_requests,1);assert.equal(db.current.pages,1);assert.equal(db.publications.length,0);
});
test('publication failure rolls back and preserves earlier publication pointer',async()=>{
 const initial=job();initial.published_scan_id='old-publication';const db=database(initial,true),p=provider();const result=await run(db,p);
 assert.equal(result.ok,false);assert.equal(db.current.published_scan_id,'old-publication');assert.equal(db.publications.length,0);assert.ok(db.current.last_error);assert.ok(db.calls.some(call=>call.sql==='ROLLBACK'));
});
test('changed transaction payload fails before checkpoint advancement',async()=>{
 const db=database(),p=provider();await run(db,p,{pages:2});const before=db.current.pages;
 const j=structuredClone(db.current);const record=receiptPage({...j,state:{...j.state,cursor:{}}},page([{...row,contribution_receipt_amount:'11.25'}])).records[0];
 await assert.rejects(commitStep(db.client,j,{phase:'receipts',state:j.state,records:[record]}),{code:'PAC_RECORD_CHANGED_DURING_SCAN'});assert.equal(db.current.pages,before);
});
test('published empty scope is distinct from no data assessed; read lookup is bound to cycle and candidates',async()=>{
 const calls=[];const pool={query:async(sql,values)=>{calls.push({sql,values});if(sql.includes('to_regclass'))return {rows:[{name:'pac_coverage_version'}]};if(sql.includes('SELECT version'))return {rows:[{version:1}]};return {rows:[{candidate_id:id,phase:'finished',receipts:[],cutoff:'2026-12-07',published_at:new Date().toISOString()}]};}};
 const rows=await applyPacCoverage(pool,[{candidate_id:id,pac_contributions:[]},{candidate_id:'H6TX00123',pac_contributions:[]}],2026);
 assert.equal(rows[0].pac_coverage.status,'scoped_scan_finished');assert.equal(rows[0].pac_coverage.has_publication,true);assert.equal(rows[1].pac_coverage.status,'not_checked');assert.deepEqual(calls.at(-1).values,[2026,[id,'H6TX00123']]);
});
test('missing storage never becomes a completed zero scan',async()=>{
 const rows=await applyPacCoverage({query:async()=>({rows:[{name:null}]})},[{candidate_id:id,pac_contributions:[]}],2026);assert.equal(rows[0].pac_coverage.status,'unavailable');assert.equal(rows[0].pac_coverage.has_publication,false);
});
test('storage has exact numeric amounts, cycle keys and atomic publication tables; no existing tables altered',()=>{
 const sql=fs.readFileSync(new URL('../db/pacCoverage.sql',import.meta.url),'utf8');assert.match(sql,/numeric\(20,2\)/);assert.match(sql,/PRIMARY KEY\(candidate_id,cycle\)/);assert.doesNotMatch(sql,/ALTER|DROP|fundraising_live|UPDATE candidates/);
});

test('provider failure records safe status, preserves progress and honors long Retry-After across runs',async()=>{
 const db=database(),p={fetch:async()=>({ok:false,status:429,headers:{get:()=> '7200'},body:{cancel:async()=>{}},bodyUsed:false})};
 const started=Date.now();const result=await run(db,p);assert.equal(result.ok,false);assert.equal(result.errors[0].code,'FEC_RATE_LIMIT');assert.equal(result.errors[0].provider_status,429);assert.equal(db.current.pages,0);assert.ok(new Date(db.current.next_due_at).getTime()>=started+7200000);assert.doesNotMatch(JSON.stringify(result),/fixture-secret/);
});
test('lookup failure preserves existing named evidence but marks coverage unavailable',async()=>{
 const original=[{committee_id:committee,amount:'15.00'}];const rows=await applyPacCoverage({query:async()=>{throw Error('fixture database problem');}},[{candidate_id:id,pac_contributions:original,funding_sources:[]}],2026);
 assert.deepEqual(rows[0].pac_contributions,original);assert.equal(rows[0].pac_coverage.status,'unavailable');
});

test('ambiguous multi-candidate committee links stop instead of assigning all receipts twice',()=>{
 assert.throws(()=>committeePage(job(),{...discovery,results:[{committee_id:committee,designation:'P',candidate_ids:[id,'H6TX00123']}]}),{code:'PAC_AMBIGUOUS_COMMITTEE_LINK'});
});
test('changed first-page discovery anchor preserves the interrupted checkpoint for review',async()=>{
 const initial=job();initial.pages=1;initial.state={page:2,anchor:'old-anchor',committees:[committee]};const db=database(initial),p=provider();const result=await run(db,p);
 assert.equal(result.ok,false);assert.equal(db.current.pages,1);assert.equal(db.current.last_error,'PAC_COMMITTEE_ANCHOR_CHANGED');assert.equal(db.publications.length,0);
});
