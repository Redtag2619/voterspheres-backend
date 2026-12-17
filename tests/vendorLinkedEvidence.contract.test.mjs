import test from 'node:test';import assert from 'node:assert/strict';
import {linkedEvidenceQuery,readVendorLinkedEvidence} from '../services/vendorLinkedEvidence.js';
function fixture(records=[{vendor_name:'Missionwired',cycle:2026,amount:'0',committee_id:'C00000001',private_notes:'secret'}],total=records.length,signature='a'.repeat(32)){
 const calls=[];let released=false;const client={query:async(sql,values)=>{calls.push({sql,values});return {rows:sql.includes('linked_vendor_rows')?[{total,signature,records}]:[]};},release(){released=true;}};
 return {pool:{connect:async()=>client},calls,released:()=>released};
}
test('invalid vendor, cycle and cursor fail before database reads',async()=>{
 for(const input of [{vendor:'',cycle:2026},{vendor:'A',cycle:2027},{vendor:'A',cycle:2026,cursor:'bad'},{vendor:'A',cycle:2026,workspace_id:1}])assert.throws(()=>linkedEvidenceQuery(input));
 const f=fixture();await assert.rejects(readVendorLinkedEvidence(f.pool,{vendor:'A',cycle:'bad'}));assert.equal(f.calls.length,0);
});
test('exact payee and cycle use published spending selection and read-only budget',async()=>{
 const f=fixture();const value=await readVendorLinkedEvidence(f.pool,{vendor:'Missionwired',cycle:'2026'});
 assert.equal(value.records[0].amount,'0');assert.equal(value.records[0].private_notes,undefined);assert.equal(value.total_saved_rows,1);
 const query=f.calls.find(c=>c.sql.includes('linked_vendor_rows'));assert.deepEqual(query.values,['Missionwired',2026,0]);assert.match(query.sql,/money_published_scan\('vendors'/);assert.match(query.sql,/vendor_name=\$1 AND cycle=\$2/);assert.match(f.calls[0].sql,/READ ONLY/);assert.equal(f.released(),true);
 assert(!f.calls.some(c=>/CREATE|INSERT|UPDATE |DELETE|ALTER/.test(c.sql)));
});
test('pagination is bound to vendor cycle and saved-row signature',async()=>{
 const f=fixture(undefined,26);const value=await readVendorLinkedEvidence(f.pool,{vendor:'Missionwired',cycle:'2026'});assert.equal(value.has_more,true);
 const next=fixture();await readVendorLinkedEvidence(next.pool,{vendor:'Missionwired',cycle:'2026',cursor:value.next_cursor});assert.equal(next.calls.find(c=>c.values).values[2],1);
 assert.throws(()=>linkedEvidenceQuery({vendor:'Different',cycle:'2026',cursor:value.next_cursor}));
 const changed=fixture(undefined,1,'b'.repeat(32));await assert.rejects(readVendorLinkedEvidence(changed.pool,{vendor:'Missionwired',cycle:'2026',cursor:value.next_cursor}),e=>e.statusCode===409);
});
test('empty result stays empty and foreign vendor/cycle records fail closed',async()=>{
 const f=fixture([]);assert.equal((await readVendorLinkedEvidence(f.pool,{vendor:'Missionwired',cycle:'2026'})).records.length,0);
 for(const row of [{vendor_name:'Foreign',cycle:2026},{vendor_name:'Missionwired',cycle:2028}]){const f=fixture([row]);await assert.rejects(readVendorLinkedEvidence(f.pool,{vendor:'Missionwired',cycle:'2026'}),e=>e.statusCode===503);assert(f.released());}
});
test('query failures roll back and release; no fallback records',async()=>{
 const calls=[];let released=false;const client={query:async sql=>{calls.push(sql);if(sql.includes('linked_vendor_rows'))throw Error('database unavailable');return {rows:[]};},release(){released=true;}};
 await assert.rejects(readVendorLinkedEvidence({connect:async()=>client},{vendor:'Missionwired',cycle:2026}));assert(calls.includes('ROLLBACK'));assert(released);
});
