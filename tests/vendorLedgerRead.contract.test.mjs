import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {requiredStorage} from '../services/vendorTransactionLedger.js';
import {ledgerQuery,encodeLedgerCursor,getVendorLedgerCoverage,getVendorLedgerTransactions} from '../services/vendorLedgerRead.service.js';
const config={lane:'vendors',cycle:2026,key:'national',national:true,committees:[]};
const scope={cycle:2026,active_scan_id:'scan-a',scan_id:'scan-a',lane:'vendors',scan_cycle:2026,scope_key:'national',config,active_status:'paused',active_pages:6,active_records:'600',active_cutoff:'2026-12-09',active_updated_at:'2026-12-09T22:16:27Z',published_scan_id:null};
function record(id,name='THE PIVOT GROUP, INC.',extra={}){return {scan_id:'scan-a',record_id:id,payload:{sub_id:id,committee_id:'C00648493',two_year_transaction_period:'2026',disbursement_amount:'50595.60',disbursement_date:'2026-03-04',recipient_name:name,transaction_id:'500273800',file_number:'2003822',image_number:'202608039899321441',memoed_subtotal:false,...extra}};}
function fixture({rows=[],scopes=[scope],holds=[],missing=false,timeout=false}={}){
 const calls=[];let released=false;
 const client={query:async(sql,params)=>{calls.push({sql,params});
  if(sql.includes('information_schema.columns'))return {rows:missing?[]:[...Object.entries(requiredStorage).flatMap(([table_name,keys])=>keys.map(column_name=>({table_name,column_name}))),...['cycle_year','is_selectable'].map(column_name=>({table_name:'election_cycles',column_name})),...['lane','cycle','scope_key','held_at','reason'].map(column_name=>({table_name:'money_import_scope_holds',column_name}))]};
  if(sql.includes('SELECT version'))return {rows:[{version:1}]};
  if(sql.includes('SELECT cycle_year'))return {rows:[2026,2028,2030].map(cycle_year=>({cycle_year}))};
  if(sql.includes('FROM public.money_import_checkpoints'))return {rows:scopes};
  if(sql.includes('FROM public.money_import_scope_holds'))return {rows:holds};
  if(sql.includes('FROM public.money_import_records')){if(timeout)throw Object.assign(Error('sensitive'),{code:'57014'});return {rows};}
  return {rows:[]};},release(){released=true;}};
 return {pool:{connect:async()=>client},calls,released:()=>released};
}
test('read-only coverage distinguishes partial, unavailable and held periods without exposing reasons',async()=>{
 const f=fixture({scopes:[scope,{...scope,cycle:2028,active_status:'not_available_yet',active_records:'0',active_pages:0}],holds:[{cycle:2026,reason:'private operational note'}]});
 const result=await getVendorLedgerCoverage(f.pool);assert.equal(result.cycles[0].archive_status,'partial');assert.equal(result.cycles[0].staged_records,'600');assert.equal(result.cycles[0].hold_status,'held');assert.equal(result.cycles[1].archive_status,'not_available_yet');assert.equal(result.cycles[2].archive_status,'not_started');assert.ok(!JSON.stringify(result).includes('private operational'));assert.equal(f.calls[0].sql,'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');assert.equal(f.calls.at(-1).sql,'ROLLBACK');assert.equal(f.released(),true);assert.ok(f.calls.every(({sql})=>!/\b(?:INSERT|UPDATE|DELETE|ALTER|CREATE|TRUNCATE)\b/i.test(sql)));
});
test('bounded payee search binds raw scan and preserves exact identifiers, negative and memo records',async()=>{
 const f=fixture({rows:[record('100','OTHER'),record('101',undefined,{disbursement_amount:'-50595.60',memoed:true}),record('102')]});
 const result=await getVendorLedgerTransactions(f.pool,{cycle:'2026',q:'pivot',limit:'1',workspace_id:'another-workspace'});assert.equal(result.examined,2);assert.equal(result.records.length,1);assert.equal(result.records[0].amount,'-50595.60');assert.equal(result.records[0].sub_id,'101');assert.equal(result.records[0].memoed,true);assert.equal(result.has_more,true);
 const call=f.calls.find(c=>c.sql.includes('FROM public.money_import_records'));assert.deepEqual(call.params,['scan-a',null,251]);assert.ok(!call.sql.includes('ILIKE'));assert.ok(!JSON.stringify(result).includes('workspace_id'));assert.equal('candidate_id' in result.records[0],false);
 const cursor=result.next_cursor;const next=fixture();await getVendorLedgerTransactions(next.pool,{q:'PIVOT',cursor});assert.equal(next.calls.find(c=>c.sql.includes('FROM public.money_import_records')).params[1],'101');
});
test('zero matching window allows continuation and never claims zero nationwide activity',async()=>{
 const f=fixture({rows:Array.from({length:251},(_,i)=>record(String(1000+i),'OTHER'))});const r=await getVendorLedgerTransactions(f.pool,{q:'pivot'});assert.equal(r.records.length,0);assert.equal(r.examined,250);assert.equal(r.has_more,true);assert.match(r.search_scope,/Not a complete national/);
});
test('invalid payloads remain undisplayed with issue count; different sub-IDs and changed images stay separate',async()=>{
 const f=fixture({rows:[record('100'),record('101',undefined,{image_number:'202603059837890255'}),record('102',undefined,{sub_id:123})]});const r=await getVendorLedgerTransactions(f.pool);assert.equal(r.records.length,2);assert.equal(r.issues_count,1);assert.notEqual(r.records[0].record_key,r.records[1].record_key);
});
test('held cycles and unavailable periods do not read raw records',async()=>{
 for(const options of [{holds:[{cycle:2026}]},{scopes:[{...scope,active_status:'not_available_yet'}]}]){const f=fixture(options);const r=await getVendorLedgerTransactions(f.pool);assert.equal(r.records.length,0);assert.ok(!f.calls.some(c=>c.sql.includes('FROM public.money_import_records')));}
});
test('missing schema returns unavailable without migrations; timeouts roll back and release',async()=>{
 const f=fixture({missing:true});assert.equal((await getVendorLedgerTransactions(f.pool)).available,false);assert.equal(f.calls.at(-1).sql,'ROLLBACK');
 const t=fixture({timeout:true});await assert.rejects(getVendorLedgerTransactions(t.pool),{code:'LEDGER_READ_TIMEOUT',statusCode:503});assert.equal(t.calls.at(-1).sql,'ROLLBACK');assert.equal(t.released(),true);
});
test('stale or mismatched cursor and conflicting scan metadata fail before record access',async()=>{
 for(const [cursor,code] of [[encodeLedgerCursor({scan:'other-scan',after:'100',cycle:2026,folded:''}),'LEDGER_SCAN_CHANGED'],[encodeLedgerCursor({scan:'scan-a',after:'100',cycle:2028,folded:''}),'LEDGER_CURSOR_FILTER_MISMATCH'],['!','INVALID_LEDGER_CURSOR']]){const f=fixture();await assert.rejects(getVendorLedgerTransactions(f.pool,{cursor}),{code});assert.ok(!f.calls.some(c=>c.sql.includes('FROM public.money_import_records')));}
 const f=fixture({scopes:[{...scope,config:{...config,lane:'donors'}}]});await assert.rejects(getVendorLedgerTransactions(f.pool),{code:'LEDGER_SCOPE_REQUIRES_REVIEW'});
});
test('query budgets and selectable election periods are enforced',async()=>{
 for(const input of [{cycle:'2027'},{cycle:'2026 OR 1=1'},{q:['pivot']},{limit:51},{q:'a'.repeat(101)}])assert.throws(()=>ledgerQuery(input));
 await assert.rejects(getVendorLedgerTransactions(fixture().pool,{cycle:2032}),{code:'LEDGER_CYCLE_NOT_SELECTABLE'});
});
test('new router endpoints deny missing auth before any database call and use only verified context',async()=>{
 const source=fs.readFileSync(new URL('../routes/consultants.routes.js',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'').replace(/export default router;/,'');const handlers=new Map();let reads=0;
 vm.runInNewContext(source,{express:{Router:()=>({get:(path,handler)=>handlers.set(path,handler)})},pool:{},getVendorLedgerCoverage:async()=>{reads++;return {ok:true};},getVendorLedgerTransactions:async()=>{reads++;return {ok:true};},getDirectMailDirectory(){},console});
 for(const path of ['/vendor-ledger/coverage','/vendor-ledger/transactions']){let code=200;const res={status(n){code=n;return this;},json(v){return v;}};await handlers.get(path)({query:{user_id:'1'}},res);assert.equal(code,401);assert.equal(reads,0);}
 await handlers.get('/vendor-ledger/coverage')({user:{id:1}}, {json:v=>v});assert.equal(reads,1);
});
