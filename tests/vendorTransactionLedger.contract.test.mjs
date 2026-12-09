import test from 'node:test';
import assert from 'node:assert/strict';
import {requiredStorage,storageCompatibility,projectVendorRecord,groupExactObservations,readLedgerPage,inspectVendorLedger} from '../services/vendorTransactionLedger.js';
const scope={lane:'vendors',cycle:2026,scope_key:'national',published_scan_id:'scan-1',published_status:'completed',published_lane:'vendors',published_cycle:2026,published_scope_key:'national',config:{lane:'vendors',cycle:2026,key:'national',committees:[],national:true},cutoff:'2026-12-09'};
const row=(patch={})=>({record_id:'4082420261584659287',scan_id:'scan-1',source_digest:'original-digest',payload:{sub_id:'4082420261584659287',committee_id:'C00648493',two_year_transaction_period:'2026',disbursement_amount:'57642.32',disbursement_date:'2026-02-17',recipient_name:'THE PIVOT GROUP, INC.',recipient_city:'WASHINGTON',recipient_state:'DC',recipient_zip:'200023627',transaction_id:'500270870',file_number:'2003820',image_number:'202608039899321115',amendment_indicator:'N',memoed_subtotal:false,...patch}});
const columns=()=>Object.entries(requiredStorage).flatMap(([table_name,keys])=>keys.map(column_name=>({table_name,column_name,data_type:'text'})));
test('storage compatibility is explicit and missing schema does not trigger a migration',()=>{
 assert.equal(storageCompatibility(columns()).compatible,true);const c=columns().filter(c=>c.column_name!=='payload');assert.equal(storageCompatibility(c).compatible,false);assert.ok(storageCompatibility(c).missing.includes('money_import_records.payload'));
});
test('exact identifiers, amounts, recipient address and filing/memo fields survive projection',()=>{
 const p=projectVendorRecord(row(),scope);assert.equal(p.sub_id,'4082420261584659287');assert.equal(p.amount,'57642.32');assert.equal(p.file_number,'2003820');assert.equal(p.recipient_zip,'200023627');assert.equal(p.amendment_indicator,'N');assert.equal(p.memoed_subtotal,false);assert.equal('consultant_id'in p,false);
});
test('different committees, periods and record-ID conflicts fail rather than silently relabel',()=>{
 assert.throws(()=>projectVendorRecord(row({two_year_transaction_period:'2028'}),scope),/CYCLE_MISMATCH/);
 assert.throws(()=>projectVendorRecord(row(),{...scope,config:{committees:['C00000001']}}),/COMMITTEE_SCOPE/);
 assert.throws(()=>projectVendorRecord({...row(),record_id:'wrong'},scope),/ID_MISMATCH/);
});
test('unsafe numeric IDs and amounts fail closed while negative and memo records are retained',()=>{
 assert.throws(()=>projectVendorRecord(row({sub_id:4082420261584659287}),scope),/UNSAFE/);
 assert.throws(()=>projectVendorRecord(row({disbursement_amount:57642.32}),scope),/UNSAFE|NONSTRING/);
 const p=projectVendorRecord(row({disbursement_amount:'-100.00',memoed:true}),scope);assert.equal(p.amount,'-100.00');assert.equal(p.memoed,true);
});
test('2025 belongs to transaction period 2026; out-of-period/cutoff dates fail and missing date stays unknown',()=>{
 assert.equal(projectVendorRecord(row({disbursement_date:'2025-07-22'}),scope).cycle,2026);
 assert.throws(()=>projectVendorRecord(row({disbursement_date:'2024-12-31'}),scope),/OUTSIDE/);
 assert.throws(()=>projectVendorRecord(row({disbursement_date:'2026-12-10'}),scope),/CUTOFF/);
 assert.ok(projectVendorRecord(row({disbursement_date:null}),scope).review_flags.includes('transaction_date_missing'));
});
test('exact observations across overlapping scans group once without summing money',()=>{
 const a=projectVendorRecord(row(),scope),b=projectVendorRecord({...row(),scan_id:'scan-2'},{...scope,scope_key:'committees:C00648493'});
 const grouped=groupExactObservations([a,b]);assert.equal(grouped.length,1);assert.equal(grouped[0].observations.length,2);assert.equal(grouped[0].amount,'57642.32');assert.equal(a.observations.length,1);
});
test('changed payload versions and distinct sub-IDs for the same transaction are never collapsed',()=>{
 const a=projectVendorRecord(row(),scope),b=projectVendorRecord(row({image_number:'202603059837890255'}),scope);
 const cRow=row({sub_id:'4082420261584659288'});cRow.record_id=cRow.payload.sub_id;const c=projectVendorRecord(cRow,scope);
 assert.equal(groupExactObservations([a,b,c]).length,3);assert.equal(a.logical_transaction_reference,c.logical_transaction_reference);
});
test('bounded reader binds scan/cursor/limit, flags bad records and reports continuation',async()=>{
 const calls=[];const result=await readLedgerPage({query:async(sql,params)=>{calls.push({sql,params});return {rows:[row(),{...row(),record_id:'invalid'},row()]};}},scope,{limit:2});
 assert.equal(result.records.length,1);assert.equal(result.issues.length,1);assert.equal(result.has_more,true);assert.equal(result.next_cursor,'invalid');assert.deepEqual(calls[0].params,['scan-1',null,3]);assert.match(calls[0].sql,/ORDER BY record_id LIMIT \$3/);
});
test('schema failure rolls back and makes no provider/storage mutation calls',async()=>{
 const calls=[];const r=await inspectVendorLedger({query:async sql=>{calls.push(sql);return {rows:[]};}});assert.equal(r.ok,false);assert.equal(calls.at(-1),'ROLLBACK');assert.ok(!calls.some(s=>s.includes('FROM public.money_import_records')));
});
test('only valid completed publication pointers are read; active scans and hold state stay separate',async()=>{
 const calls=[];const client={query:async(sql,params)=>{calls.push({sql,params});
  if(sql.includes('information_schema'))return {rows:columns()};if(sql.includes('SELECT version'))return {rows:[{version:1}]};
  if(sql.includes('FROM public.money_import_checkpoints'))return {rows:[{...scope,active_status:'paused',active_last_error:'FEC_REQUEST_FAILED'}]};
  if(sql.includes('FROM public.money_import_records'))return {rows:[row()]};return {rows:[]};}};
 const r=await inspectVendorLedger(client);assert.equal(r.ok,true);assert.equal(r.record_versions.length,1);assert.equal(r.scopes[0].active_last_error,'FEC_REQUEST_FAILED');assert.equal(r.scopes[0].hold_status,'unknown');
 assert.match(calls[0].sql,/REPEATABLE READ READ ONLY/);assert.equal(calls.at(-1).sql,'ROLLBACK');assert.ok(calls.every(c=>!/\b(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|COMMIT)\b/.test(c.sql)));
});
test('invalid publication pointer is surfaced without reading its rows',async()=>{
 let read=0;const r=await inspectVendorLedger({query:async sql=>{
  if(sql.includes('information_schema'))return {rows:columns()};if(sql.includes('SELECT version'))return {rows:[{version:1}]};if(sql.includes('FROM public.money_import_checkpoints'))return {rows:[{...scope,published_cycle:2028}]};if(sql.includes('FROM public.money_import_records'))read++;return {rows:[]};}});
 assert.equal(r.ok,false);assert.equal(read,0);assert.equal(r.issues[0].code,'PUBLICATION_POINTER_REQUIRES_REVIEW');
});
test('query errors roll back and do not change scan pointers or holds',async()=>{
 const calls=[];await assert.rejects(inspectVendorLedger({query:async sql=>{calls.push(sql);if(sql.includes('information_schema'))throw Error('test failure');return {rows:[]};}}),/test failure/);assert.equal(calls.at(-1),'ROLLBACK');
});
