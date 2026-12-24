import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {vendorSpendReadCte,vendorSpendReadSql} from '../services/vendorSpendRead.js';
import {vendorSpendOverviewSql,readVendorSpendOverview,vendorActiveCutoff,vendorOverviewReferenceQueries} from '../services/vendorSpendOverview.js';

test('cycle pushdown is explicit, default callers unchanged, publication winner unchanged',()=>{
 const original=vendorSpendReadCte(),scoped=vendorSpendReadCte({cycleScoped:true});
 assert.equal(scoped.replace('b.cycle=$4','').replace('b WHERE \n','b\n').replace('s.cycle=$4 AND ',''),original);
 assert.match(scoped,/WHERE b\.cycle=\$4/);
 assert.match(scoped,/WHERE s\.cycle=\$4 AND EXISTS/);
 assert.match(scoped,/money_published_scan\('vendors',cycle,committee_id\)/);
 assert.match(scoped,/c\.published_scan_id=v\.scan_id/);
 assert.equal(vendorSpendReadSql('SELECT 1','legacy'),'SELECT 1');
 assert.equal(vendorSpendReadSql('SELECT 1','optimized'),original+'\nSELECT 1');
});

test('single scoped read; full totals independent of presentation limits',()=>{
 const sql=vendorSpendOverviewSql('optimized');
 assert.equal((sql.match(/money_published_scan\(/g)||[]).length,1);
 assert.equal((sql.match(/jsonb_populate_record\(/g)||[]).length,1);
 assert.match(sql,/SUM\(contract_value\), 0\)::text FROM overview_vendors/);
 assert.match(sql,/COUNT\(\*\)::int FROM overview_vendors\) AS total_vendors/);
 assert.match(sql,/LIMIT \$5/);
 assert.match(sql,/LIMIT 20/);assert.match(sql,/LIMIT 50/);assert.match(sql,/LIMIT 25/);
 assert.equal(vendorOverviewReferenceQueries.length,4);
 for(const query of vendorOverviewReferenceQueries)assert.match(query,/AND cycle = \$4/);
 assert.doesNotMatch(sql,/\b(?:INSERT|UPDATE|DELETE|ALTER|CREATE|TRUNCATE)\b/i);
 const legacy=vendorSpendOverviewSql('legacy');
 assert.doesNotMatch(legacy,/money_published_scan\(/);
 assert.equal((legacy.match(/FROM public\.vendor_fec_spend_read/g)||[]).length,4);
 assert.throws(()=>vendorSpendOverviewSql('unsupported'),{code:'INVALID_VENDOR_READ_MODE'});
});

test('reader executes one parameterized query and retains exact numeric text',async()=>{
 const values=['TX','pivot','Direct Mail',2026,100],calls=[];
 const row={vendors:[{contract_value:'12.00'}],categories:[],states:[],committees:[],
 total_vendors:250,total_spend:'9007199254740993.12',active_vendors:4,states_covered:1,categories_covered:1};
 const now=Date.UTC(2026,11,24,17,0,0);
 const db={query:async(sql,params)=>{calls.push({sql,params});return {rows:[row]};}};
 assert.equal(await readVendorSpendOverview(db,values,{now,mode:'optimized'}),row);
 assert.equal(calls.length,1);
 assert.deepEqual(calls[0].params,[...values,vendorActiveCutoff(now)]);
 assert.equal(values.length,5);
});

test('real empty result is distinct from invalid data or timeout',async()=>{
 const row={vendors:[],categories:[],states:[],committees:[],total_vendors:0,total_spend:'0',
 active_vendors:0,states_covered:0,categories_covered:0};
 const args=['','','',2028,100];
 assert.equal(await readVendorSpendOverview({query:async()=>({rows:[row]})},args),row);
 await assert.rejects(readVendorSpendOverview({query:async()=>({rows:[]})},args),{code:'INVALID_VENDOR_OVERVIEW'});
 await assert.rejects(readVendorSpendOverview({query:async()=>{throw Object.assign(Error('timeout'),{code:'57014'});}},args),{code:'57014'});
});

test('spending route keeps read-only wrapper and response compatibility',()=>{
 const route=fs.readFileSync(new URL('../routes/vendorFec.routes.js',import.meta.url),'utf8');
 const spend=route.slice(route.indexOf('router.get("/spend"'));
 assert.match(spend,/withVendorRead\(pool/);
 assert.equal((spend.match(/readVendorSpendOverview\(db/g)||[]).length,1);
 assert.match(spend,/readMoneyImportCoverage\(db/);
 assert.match(spend,/total_spend: Number\(overview.total_spend\)/);
 assert.match(spend,/total_vendors: overview.total_vendors/);
 assert.match(spend,/returned_vendor_count: results.length/);
 assert.match(spend,/national_completeness_certified: false/);
 assert.match(spend,/vendorReadFailure\(error\)/);
 assert.doesNotMatch(spend,/ensureVendorFecTables\(|syncFecVendorSpend\(|upsertVendorSpend\(/);
 for(const name of ['results','vendors','rows','categories','states','committees','performance','performanceSummary','intel','summary','_live_fec']){
  assert.match(spend,new RegExp('\\b'+name+'\\b'));
 }
});
