// Read-only database validation. No provider calls, schema changes or imports.
import fs from 'node:fs/promises';
import path from 'node:path';
import {vendorSpendReadSql} from '../services/vendorSpendRead.js';
import {vendorSpendQueries} from '../services/vendorSpendQueryChecks.js';
const args=process.argv.slice(2);
if(args.some(a=>!/^--cycle=\d{4}$/.test(a)&&!a.startsWith('--output=')))throw new Error('Only --cycle=YYYY and --output=path are accepted');
const cycle=Number(args.find(a=>a.startsWith('--cycle='))?.slice(8)||2026);
if(cycle<2000||cycle>2100)throw new Error('Invalid cycle');
const output=args.find(a=>a.startsWith('--output='))?.slice(9)||'diagnostics/vendor-spend-validation.json';
const {pool}=await import('../db/pool.js');
let client;
const report={checked_at:new Date().toISOString(),cycle,ok:false,parity:[],runs:[],policy:'Read-only database validation. No schema, records, publications or provider calls changed. Report file written locally.'};
try{
 client=await pool.connect();await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 await client.query("SET LOCAL statement_timeout = '30s'");await client.query("SET LOCAL lock_timeout = '2s'");
 async function attempt(fn){await client.query('SAVEPOINT vendor_check');try{const r=await fn();await client.query('RELEASE SAVEPOINT vendor_check');return {ok:true,...r};}catch(e){await client.query('ROLLBACK TO SAVEPOINT vendor_check');await client.query('RELEASE SAVEPOINT vendor_check');return {ok:false,code:e.code||'VALIDATION_FAILED'};}}
 async function parity(name,sql,params){const optimized=vendorSpendReadSql(sql);const r=await attempt(async()=>{const data=await client.query(`WITH original AS MATERIALIZED (${sql}), optimized AS MATERIALIZED (${optimized}) SELECT (SELECT COUNT(*)::text FROM original) AS original_rows,(SELECT COUNT(*)::text FROM optimized) AS optimized_rows,(SELECT COUNT(*)::text FROM (SELECT * FROM original EXCEPT ALL SELECT * FROM optimized) d) AS original_only,(SELECT COUNT(*)::text FROM (SELECT * FROM optimized EXCEPT ALL SELECT * FROM original) d) AS optimized_only`,params);const row=data.rows[0];return {...row,equal:row.original_only==='0'&&row.optimized_only==='0'};});report.parity.push({name,...r});}
 await parity('full_cycle_rows','SELECT * FROM vendor_fec_spend_read WHERE cycle=$1',[cycle]);
 const cases=[{name:'all_states',params:['','','',cycle,250]},{name:'state_TX',params:['TX','','',cycle,250]},{name:'search_pivot',params:['','pivot','',cycle,250]},{name:'category_Direct_Mail',params:['','','Direct Mail',cycle,250]}];
 for(const c of cases)for(let i=0;i<4;i++)await parity(`${c.name}_${['vendors','categories','states','committees'][i]}`,vendorSpendQueries[i],i===0?c.params:c.params.slice(0,4));
 for(const mode of ['legacy','optimized','optimized','legacy']){const started=Date.now();const per=[];const result=await attempt(async()=>{for(let i=0;i<4;i++){const t=Date.now();await client.query(vendorSpendReadSql(vendorSpendQueries[i],mode),i===0?['','','',cycle,250]:['','','',cycle]);per.push(Date.now()-t);}return {elapsed_ms:Date.now()-started,per_query_ms:per};});report.runs.push({mode,...result});}
 const optimized=report.runs.filter(r=>r.mode==='optimized');report.ok=report.parity.every(r=>r.ok&&r.equal)&&optimized.length===2&&optimized.every(r=>r.ok&&r.per_query_ms.every(ms=>ms<6000));
 report.performance_gate='Each query in both optimized runs must finish under 6000ms, leaving headroom below the existing 8000ms statement budget. Full endpoint/concurrency checks remain separate.';
}catch(e){report.error_code=e.code||'VALIDATION_FAILED';}finally{if(client){await client.query('ROLLBACK').catch(()=>{});client.release();}await pool.end();}
await fs.mkdir(path.dirname(path.resolve(output)),{recursive:true});await fs.writeFile(output,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({...report,output:path.resolve(output)},null,2));if(!report.ok)process.exitCode=1;
