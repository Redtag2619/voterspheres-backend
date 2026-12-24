// Route-level contract: execute the actual /spend callback, consolidated SQL
// reader and read-only transaction wrapper; replace only the DB and coverage I/O.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {vendorSpendReadSql} from '../services/vendorSpendRead.js';
import {readVendorSpendOverview,vendorSpendOverviewSql,vendorActiveCutoff,vendorOverviewReferenceQueries} from '../services/vendorSpendOverview.js';
import {withVendorRead,vendorReadFailure} from '../services/vendorReadBudget.js';

const source=fs.readFileSync(new URL('../routes/vendorFec.routes.js',import.meta.url),'utf8');
const baseline=fs.readFileSync(new URL('./fixtures/vendorSpend.before.txt',import.meta.url),'utf8');
const NOW=Date.parse('2026-12-24T18:00:00Z');
class FixedDate extends Date {
  constructor(...args){super(...(args.length?args:[NOW]));}
  static now(){return NOW;}
}
const json=value=>JSON.parse(JSON.stringify(value));
const groupNames=['vendors','categories','states','committees'];
// Only the historical fixture is permitted to emit these exact recorded DDL
// statements into the in-memory mock. The replacement route rejects any DDL.
const historicalDDL = [
  "CREATE TABLE IF NOT EXISTS vendor_fec_spend ( id SERIAL PRIMARY KEY, vendor_name TEXT, payee_name TEXT, committee_id TEXT, committee_name TEXT, state TEXT, payee_state TEXT, payee_city TEXT, payee_zip TEXT, purpose TEXT, category TEXT, amount NUMERIC DEFAULT 0, disbursement_date DATE, cycle INTEGER, transaction_id TEXT, source TEXT DEFAULT 'fec_schedule_b', source_updated_at TIMESTAMP DEFAULT NOW(), created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW() )",
  "ALTER TABLE vendor_fec_spend ADD COLUMN IF NOT EXISTS vendor_name TEXT",
  "ALTER TABLE vendor_fec_spend ADD COLUMN IF NOT EXISTS payee_name TEXT",
  "ALTER TABLE vendor_fec_spend ADD COLUMN IF NOT EXISTS committee_id TEXT",
  "ALTER TABLE vendor_fec_spend ADD COLUMN IF NOT EXISTS committee_name TEXT",
  "ALTER TABLE vendor_fec_spend ADD COLUMN IF NOT EXISTS state TEXT",
  "ALTER TABLE vendor_fec_spend ADD COLUMN IF NOT EXISTS payee_state TEXT",
  "ALTER TABLE vendor_fec_spend ADD COLUMN IF NOT EXISTS payee_city TEXT",
  "ALTER TABLE vendor_fec_spend ADD COLUMN IF NOT EXISTS payee_zip TEXT",
  "ALTER TABLE vendor_fec_spend ADD COLUMN IF NOT EXISTS purpose TEXT",
  "ALTER TABLE vendor_fec_spend ADD COLUMN IF NOT EXISTS category TEXT",
  "ALTER TABLE vendor_fec_spend ADD COLUMN IF NOT EXISTS amount NUMERIC DEFAULT 0",
  "ALTER TABLE vendor_fec_spend ADD COLUMN IF NOT EXISTS disbursement_date DATE",
  "ALTER TABLE vendor_fec_spend ADD COLUMN IF NOT EXISTS cycle INTEGER",
  "ALTER TABLE vendor_fec_spend ADD COLUMN IF NOT EXISTS transaction_id TEXT",
  "ALTER TABLE vendor_fec_spend ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'fec_schedule_b'",
  "ALTER TABLE vendor_fec_spend ADD COLUMN IF NOT EXISTS source_updated_at TIMESTAMP DEFAULT NOW()",
  "CREATE INDEX IF NOT EXISTS idx_vendor_fec_spend_vendor ON vendor_fec_spend(vendor_name)",
  "CREATE INDEX IF NOT EXISTS idx_vendor_fec_spend_state ON vendor_fec_spend(state)",
  "CREATE INDEX IF NOT EXISTS idx_vendor_fec_spend_cycle ON vendor_fec_spend(cycle)",
  "CREATE INDEX IF NOT EXISTS idx_vendor_fec_spend_category ON vendor_fec_spend(category)",
  "CREATE INDEX IF NOT EXISTS idx_vendor_fec_spend_transaction ON vendor_fec_spend(transaction_id)"
];
const normalizeSQL=sql=>sql.trim().replace(/\s+/g,' ');

const controlStatements=[
  'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
  "SET LOCAL statement_timeout = '8s'",
  "SET LOCAL lock_timeout = '2s'",
  "SET LOCAL idle_in_transaction_session_timeout = '15s'",
];
const sampleVendor={
  vendor_name:'Sample Vendor',payee_name:'Sample Vendor',state:'TX',
  category:'Direct Mail',contract_value:'12.34',transaction_count:2,
  committee_count:1,state_count:1,last_spend_date:'2026-11-01',
  source_updated_at:'2026-12-20T09:10:11.123',source:'fec_schedule_b',
  committee_clients:'Committee',services:'Mail',
};
const groupMetric={vendor_count:1,transaction_count:2,total_amount:'12.34'};
function overview(overrides={}){
  return {
    vendors:[{...sampleVendor}],
    categories:[{category:'Direct Mail',...groupMetric}],
    states:[{state:'TX',...groupMetric}],
    committees:[{committee_id:'C00000001',committee_name:'Committee',...groupMetric}],
    total_vendors:1,total_spend:'12.34',active_vendors:1,states_covered:1,categories_covered:1,
    ...overrides,
  };
}
function load(route,{legacy=false,mode='optimized',row=overview(),failCode=null,coverageFailCode=null}={}){
  const handlers={},queries=[],controls=[],coverageCalls=[],releases=[],unexpected=[],historicalSchemaCalls=[];
  const db={
    query:async(sql,values)=>{
      const clean=sql.trim();
      if(controlStatements.includes(clean)||clean==='COMMIT'||clean==='ROLLBACK'){
        controls.push(clean);return {rows:[]};
      }
      if(legacy && historicalDDL.includes(normalizeSQL(clean))){
        assert.equal(values,undefined);
        historicalSchemaCalls.push(normalizeSQL(clean));
        return {rows:[]}; // No real schema call; purely an in-memory record.
      }
      const entry={sql:clean,values:json(values??[])};
      queries.push(entry);
      if(!/^(SELECT|WITH)\b/i.test(clean)||/\b(CREATE|ALTER|INSERT|UPDATE|DELETE|DROP|TRUNCATE)\b/i.test(clean)){
        unexpected.push(clean);throw Error('Unexpected non-read query');
      }
      if(failCode)throw Object.assign(Error('secret database detail'),{code:failCode});
      if(!legacy)return {rows:row===null?[]:[row]};
      const key=groupNames[queries.length-1];
      assert(key,'unexpected baseline query');
      // node-postgres decodes DATE/TIMESTAMP columns as Date objects, while the
      // consolidated SQL returns JSON date strings. Compare actual wire JSON.
      const rows=row[key].map(r=>key==='vendors'?{
        ...r,last_spend_date:r.last_spend_date==null?null:new Date(r.last_spend_date+'T00:00:00'),
        source_updated_at:r.source_updated_at==null?null:new Date(r.source_updated_at),
      }:r);
      return {rows};
    },
    release:error=>releases.push(error),
  };
  let connections=0;
  const pool={
    connect:async()=>{connections++;return db;},
    query:async(...args)=>{if(!legacy){unexpected.push('pool.query');throw Error('Unscoped read');}return db.query(...args);},
  };
  const router={get:(url,fn)=>handlers[url]=fn,post:()=>{}};
  const blocked=()=>{unexpected.push('provider/import');throw Error('Unexpected provider/import call');};
  const ctx={
    Date:FixedDate,process:{env:{}},console:{error:()=>{}},express:{Router:()=>router},pool,
    fetch:blocked,requirePlatformOperator:()=>{},financeElectionCycle:Number,
    readMoneyImportCoverage:async(client,lane,cycle)=>{
      assert.equal(client,legacy?pool:db);
      coverageCalls.push({lane,cycle});
      if(coverageFailCode)throw Object.assign(Error('secret coverage detail'),{code:coverageFailCode});
      return {lane,cycle};
    },
    runResumableMoneyImports:blocked,readVendorLinkedEvidence:blocked,
    withVendorRead:legacy?async(_pool,fn)=>fn(db):withVendorRead,
    vendorReadFailure,
    vendorSpendReadSql:sql=>vendorSpendReadSql(sql,'legacy'),
    // The same real reader as production, with an explicit test mode rather than
    // depending on the shell's VENDOR_SPEND_QUERY_MODE.
    readVendorSpendOverview:(client,values,options)=>readVendorSpendOverview(client,values,{...options,mode}),
  };
  vm.runInNewContext(route.replace(/^import .*;\s*$/gm,'').replace('export default router;',''),ctx);
  assert.equal(typeof handlers['/spend'],'function');
  return {handler:handlers['/spend'],queries,controls,coverageCalls,releases,unexpected,historicalSchemaCalls,get connections(){return connections;}};
}
async function invoke(app,query={cycle:'2026',state:' tx ',q:' Sample ',category:' Direct Mail ',limit:'25'}){
  let status=200,body,count=0;
  const res={status:s=>{status=s;return res;},json:x=>{body=x;count++;return res;}};
  await app.handler({query},res);
  assert.equal(count,1);
  return json({status,body});
}
function assertRead(app,{rollback=false,coverage=true,mode='optimized',limit=25}={}){
  assert.equal(app.connections,1);
  assert.equal(app.releases.length,1);
  assert.deepEqual(app.unexpected,[]);
  assert.deepEqual(app.historicalSchemaCalls,[]);
  assert.deepEqual(app.controls,[...controlStatements,rollback?'ROLLBACK':'COMMIT']);
  assert.equal(app.queries.length,1);
  assert.equal(app.queries[0].sql,vendorSpendOverviewSql(mode).trim());
  assert.deepEqual(app.queries[0].values,['TX','Sample','Direct Mail',2026,limit,vendorActiveCutoff(NOW)]);
  assert.deepEqual(app.coverageCalls,coverage?[{lane:'vendors',cycle:2026}]:[]);
}
function withOverviewMetadata(before){
  return {
    ...before,
    summary:{...before.summary,returned_vendor_count:before.results.length,
      total_spend_scope:'matching_visible_imported_records',national_completeness_certified:false},
    performance_scope:'returned_vendor_rows',
    data_status:before.results.length?'available':'no_visible_imported_records',
  };
}

test('actual spend handler retains baseline response and uses one scoped parameterized read',async()=>{
  const before=load(baseline,{legacy:true});
  const after=load(source);
  const old=await invoke(before),out=await invoke(after);
  assert.equal(old.status,200,JSON.stringify(old.body));
  assert.deepEqual(before.historicalSchemaCalls,historicalDDL);
  assert.deepEqual(before.unexpected,[]);
  assert.deepEqual(before.coverageCalls,[{lane:'vendors',cycle:2026}]);
  assert.equal(before.queries.length,4);
  assert.deepEqual(before.queries.map(q=>normalizeSQL(q.sql)),vendorOverviewReferenceQueries.map(normalizeSQL));
  assert.deepEqual(before.queries.map(q=>q.values),[
    ['TX','Sample','Direct Mail',2026,25],
    ['TX','Sample','Direct Mail',2026],
    ['TX','Sample','Direct Mail',2026],
    ['TX','Sample','Direct Mail',2026],
  ]);
  assert.equal(out.status,200);
  assert.deepEqual(out.body,withOverviewMetadata(old.body));
  assert.equal(out.body.results[0].last_spend_date,new Date(sampleVendor.last_spend_date+'T00:00:00').toISOString());
  assert.equal(out.body.results[0].source_updated_at,new Date(sampleVendor.source_updated_at).toISOString());
  assertRead(after);
});

test('actual spend summary describes all filtered rows, not the limited results array',async()=>{
  const app=load(source,{row:overview({total_vendors:7,active_vendors:3,total_spend:'1234.56',states_covered:2,categories_covered:4})});
  const out=await invoke(app,{cycle:'2026',state:'TX',q:'Sample',category:'Direct Mail',limit:1});
  assert.equal(out.status,200);
  assert.equal(out.body.results.length,1);
  assert.equal(out.body.summary.returned_vendor_count,1);
  assert.equal(out.body.summary.total_vendors,7);
  assert.equal(out.body.summary.total_spend,1234.56);
  assert.equal(out.body.summary.active_vendors,3);
  for(const key of ['total_vendors','active_vendors','states_covered','categories_covered']){
    assert.equal(out.body.intel.summary[key],out.body.summary[key]);
  }
  assert.equal(out.body.summary.national_completeness_certified,false);
  assert.equal(out.body.performance_scope,'returned_vendor_rows');
  assertRead(app,{limit:1});
});

test('actual spend handler commits a real empty response without claiming national completeness',async()=>{
  const app=load(source,{row:overview({vendors:[],categories:[],states:[],committees:[],total_vendors:0,active_vendors:0,total_spend:'0',states_covered:0,categories_covered:0})});
  const out=await invoke(app);
  assert.equal(out.status,200);
  for(const key of ['results','vendors','rows','categories','states','committees','performance'])assert.deepEqual(out.body[key],[]);
  assert.equal(out.body.summary.total_vendors,0);
  assert.equal(out.body.summary.total_spend,0);
  assert.equal(out.body.summary.national_completeness_certified,false);
  assert.equal(out.body.data_status,'no_visible_imported_records');
  assertRead(app);
});

for(const code of ['57014','55P03']){
  test('actual spend handler rolls back and returns safe busy response on '+code,async()=>{
    const app=load(source,{failCode:code});
    const out=await invoke(app);
    assert.equal(out.status,503);
    assert.equal(out.body.code,'VENDOR_READ_BUSY');
    assert.equal(out.body.results,undefined);
    assert(!JSON.stringify(out).includes('secret'));
    assertRead(app,{rollback:true,coverage:false});
  });
}

test('malformed aggregate response is unavailable, never a successful zero',async()=>{
  for(const row of [null,overview({total_spend:null}),overview({vendors:null})]){
    const app=load(source,{row});
    const out=await invoke(app);
    assert.equal(out.status,503);
    assert.equal(out.body.code,'VENDOR_READ_UNAVAILABLE');
    assert.equal(out.body.results,undefined);
    assertRead(app,{rollback:true,coverage:false});
  }
});

test('schema and unexpected SQL failures are sanitized and roll back',async()=>{
  for(const [failCode,expected] of [['42P01','VENDOR_SCHEMA_UNAVAILABLE'],['42703','VENDOR_SCHEMA_UNAVAILABLE'],['XX000','VENDOR_READ_UNAVAILABLE']]){
    const app=load(source,{failCode});
    const out=await invoke(app);
    assert.equal(out.status,503);
    assert.equal(out.body.code,expected);
    assert(!JSON.stringify(out).includes('secret'));
    assert.equal(out.body.results,undefined);
    assertRead(app,{rollback:true,coverage:false});
  }
});

test('coverage-read failure does not expose incomplete successful payload',async()=>{
  const app=load(source,{coverageFailCode:'57014'});
  const out=await invoke(app);
  assert.equal(out.status,503);
  assert.equal(out.body.code,'VENDOR_READ_BUSY');
  assert.equal(out.body.results,undefined);
  assert(!JSON.stringify(out).includes('secret'));
  assertRead(app,{rollback:true});
});

test('explicit legacy query mode remains bounded and parameterized',async()=>{
  const app=load(source,{mode:'legacy'});
  const out=await invoke(app);
  assert.equal(out.status,200);
  assertRead(app,{mode:'legacy'});
});
