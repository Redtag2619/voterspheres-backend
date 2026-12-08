import fs from 'node:fs';
import crypto from 'node:crypto';
const sql=fs.readFileSync(new URL('../db/pacCoverage.sql',import.meta.url),'utf8');
const plan=crypto.createHash('sha256').update(sql).digest('hex');
let pool,client;
try{
 const args=process.argv.slice(2);if(args.some(arg=>arg!=='--apply'&&!/^--plan=[a-f0-9]{64}$/.test(arg)))throw Error('INVALID_STORAGE_ARGUMENT');
 if(!args.includes('--apply'))console.log(JSON.stringify({mode:'preview',plan,sql,policy:'No credentials, connections, schema or data changes. Apply creates dedicated PAC tables only; existing financial tables remain untouched.'},null,2));
 else{
  if(!args.includes('--plan='+plan))throw Error('PAC_STORAGE_PLAN_MISMATCH');
  await import('dotenv/config');pool=(await import('../db/pool.js')).pool;client=await pool.connect();await client.query('BEGIN');await client.query("SET LOCAL lock_timeout='3s'");await client.query("SET LOCAL statement_timeout='30s'");
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('voterspheres:pac-storage:v1',0))");
  const names=['pac_coverage_version','pac_coverage_jobs','pac_coverage_records','pac_coverage_publications','pac_coverage_scan_history'];
  const existing=await client.query('SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=\'public\' AND relname=ANY($1::text[])',[names]);
  if(existing.rows.length)throw Error('PAC_STORAGE_ALREADY_EXISTS_REQUIRES_REVIEW');
  await client.query(sql);await client.query('COMMIT');console.log(JSON.stringify({ok:true,mode:'installed',plan,policy:'Dedicated PAC tables created. No provider requests or existing financial rows changed.'}));
 }
}catch(error){if(client)await client.query('ROLLBACK').catch(()=>{});console.error(JSON.stringify({ok:false,code:/^[A-Z_]+$/.test(error.message)?error.message:error.code||'PAC_STORAGE_FAILED'}));process.exitCode=1;}
finally{client?.release();if(pool)await pool.end();}
