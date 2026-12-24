// Read-only diagnostic. Longer timeout is used ONLY for existing reference reads;
// every candidate request retains the deployed eight-second statement budget.
import 'dotenv/config';
import {createHash} from 'node:crypto';
import {pool} from '../db/pool.js';
import {vendorSpendReadCte} from '../services/vendorSpendRead.js';
import {
  readVendorSpendOverview, vendorOverviewReferenceQueries, vendorSpendWhereSql, vendorActiveCutoff
} from '../services/vendorSpendOverview.js';
import {vendorSpendQueries} from '../services/vendorSpendQueryChecks.js';
const args = process.argv.slice(2);
if (args.length > 1 || args.some(arg => !/^--cycle=\d{4}$/.test(arg))) throw Error('Usage: --cycle=YYYY');
const cycle = Number(args[0]?.slice(8) ?? 2026);
if (cycle < 2000 || cycle > 2200 || cycle % 2) throw Error('Invalid cycle');
const names = ['vendors','categories','states','committees'];
const keys = ['total_vendors','total_spend','active_vendors','states_covered','categories_covered'];
const normalized = sql => sql.trim().replace(/\s+/g,' ');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sorted = rows => rows.map(r => JSON.stringify(r)).sort();
const stats = row => Object.fromEntries(keys.map(key => [key,row[key]]));
const now = Date.now();
const report = {ok:false,cycle,mode:'read-only baseline and candidate parity',checks:[],runs:[],
  candidate_performance_gate_ms:6000,production_statement_budget_ms:8000,
  reference_statement_budget_ms:90000,database_writes:0,provider_requests:0,national_completeness_certified:false};
let client;
try {
  if (vendorSpendQueries.length !== 4 || vendorSpendQueries.some((sql,i) => normalized(sql) !== normalized(vendorOverviewReferenceQueries[i]))) {
    throw Object.assign(new Error('Reviewed query definitions differ'),{code:'REFERENCE_QUERY_DRIFT'});
  }
  client = await pool.connect();
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await client.query("SET LOCAL lock_timeout = '2s'");
  await client.query("SET LOCAL statement_timeout = '90s'");
  // Compare every row (including duplicates, full payload projection and timestamps).
  const full = await client.query(
    vendorSpendReadCte({cycleScoped:true}) + `,
    original AS MATERIALIZED (SELECT * FROM public.vendor_fec_spend_read ${vendorSpendWhereSql}),
    optimized AS MATERIALIZED (SELECT * FROM vendor_fec_spend_read ${vendorSpendWhereSql})
    SELECT
      (SELECT COUNT(*)::text FROM original) AS original_rows,
      (SELECT COUNT(*)::text FROM optimized) AS optimized_rows,
      (SELECT COUNT(*)::text FROM (SELECT * FROM original EXCEPT ALL SELECT * FROM optimized) d) AS original_only,
      (SELECT COUNT(*)::text FROM (SELECT * FROM optimized EXCEPT ALL SELECT * FROM original) d) AS optimized_only`,
    ['','','',cycle]);
  const counts=full.rows[0];
  report.checks.push({name:'full_cycle_rows',...counts,ok:counts.original_only==='0'&&counts.optimized_only==='0'});
  const cases = [
    {name:'all_states',values:['','','',cycle,100]},
    {name:'state_TX',values:['TX','','',cycle,100]},
    {name:'search_pivot',values:['','pivot','',cycle,100]},
    {name:'category_Direct_Mail',values:['','','Direct Mail',cycle,100]},
  ];
  let all;
  for (const c of cases) {
    await client.query("SET LOCAL statement_timeout = '8s'");
    const started=Date.now();
    const actual=await readVendorSpendOverview(client,c.values,{mode:'optimized',now});
    const elapsed=Date.now()-started;
    report.runs.push({case:c.name,limit:c.values[4],elapsed_ms:elapsed,ok:elapsed<6000,
      returned_vendors:actual.vendors.length,summary:stats(actual)});
    if(c.name==='all_states') all=actual;
    await client.query("SET LOCAL statement_timeout = '90s'");
    // Independent old endpoint queries. Preserve exact numeric strings in both paths.
    for(let i=0;i<4;i++){
      const key=names[i],field=i===0?'contract_value':'total_amount';
      const query=vendorSpendQueries[i].replace('FROM vendor_fec_spend_read','FROM public.vendor_fec_spend_read');
      const old=(await client.query(
        `SELECT COALESCE(jsonb_agg(to_jsonb(r)||jsonb_build_object('${field}',r.${field}::text)),'[]'::jsonb) AS rows FROM (${query}) r`,
        i===0?c.values:c.values.slice(0,4))).rows[0].rows;
      const a=sorted(actual[key]),b=sorted(old);
      report.checks.push({name:c.name+'_'+key,old_rows:b.length,new_rows:a.length,ok:digest(a)===digest(b)});
    }
    // Independent aggregates against the authoritative visible view, with no top-N limit.
    const expected=(await client.query(
      `WITH reference_rows AS MATERIALIZED (SELECT * FROM public.vendor_fec_spend_read ${vendorSpendWhereSql}),
       grouped AS (SELECT vendor_name,MAX(disbursement_date) AS last_spend_date FROM reference_rows GROUP BY vendor_name)
       SELECT (SELECT COUNT(*)::int FROM grouped) AS total_vendors,
       (SELECT COALESCE(SUM(amount),0)::text FROM reference_rows) AS total_spend,
       (SELECT COUNT(*)::int FROM grouped WHERE last_spend_date::timestamp >= $5::timestamp) AS active_vendors,
       (SELECT COUNT(*)::int FROM (SELECT 1 FROM reference_rows GROUP BY COALESCE(state,payee_state,'National')) s) AS states_covered,
       (SELECT COUNT(*)::int FROM (SELECT 1 FROM reference_rows GROUP BY category) g) AS categories_covered`,
      [...c.values.slice(0,4),vendorActiveCutoff(now)])).rows[0];
    // Compare numeric strings through PostgreSQL (scale differences are immaterial).
    const sameAmount=(await client.query('SELECT $1::numeric = $2::numeric AS equal',[expected.total_spend,actual.total_spend])).rows[0].equal;
    report.checks.push({name:c.name+'_full_summary',ok:sameAmount&&keys.filter(k=>k!=='total_spend').every(k=>actual[k]===expected[k])});
  }
  await client.query("SET LOCAL statement_timeout = '8s'");
  for (const limit of [100,250,1]) {
    const started=Date.now();
    const row=await readVendorSpendOverview(client,['','','',cycle,limit],{mode:'optimized',now});
    const elapsed=Date.now()-started;
    report.runs.push({case:'all_states_repeat',limit,elapsed_ms:elapsed,ok:elapsed<6000,returned_vendors:row.vendors.length});
    report.checks.push({name:'summary_limit_'+limit,ok:keys.every(k=>row[k]===all[k])&&row.vendors.length===Math.min(limit,row.total_vendors)});
  }
  report.summary=stats(all);
  report.ok=report.checks.every(c=>c.ok)&&report.runs.every(r=>r.ok);
} catch (error) {
  report.error_code=/^[A-Z0-9_]{2,80}$/.test(String(error.code??''))?error.code:'VALIDATION_FAILED';
} finally {
  if(client){await client.query('ROLLBACK').catch(()=>{});client.release();}
  await pool.end();
}
console.log(JSON.stringify(report,null,2));
if(!report.ok)process.exitCode=1;
