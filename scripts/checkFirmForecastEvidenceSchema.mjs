import 'dotenv/config';
import {pool} from '../db/pool.js';
let client;
try{
 client=await pool.connect();await client.query('BEGIN READ ONLY');await client.query("SET LOCAL statement_timeout='5s'");
 const tables=['workspaces','tasks','operational_tasks','political_signals','revenue_pipeline_deals','intelligence_reports','influence_predictions','relationship_forecasts','coalition_forecasts'];
 const result=await client.query(`SELECT c.relname AS table_name, bool_or(a.attname='firm_id') AS has_firm_id FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY($1::text[]) AND a.attnum>0 AND NOT a.attisdropped GROUP BY c.relname ORDER BY c.relname`,[tables]);
 console.log(JSON.stringify({ok:true,mode:'read_only_schema_check',sources:tables.map(table=>({table,installed:result.rows.some(r=>r.table_name===table),direct_firm_ownership:result.rows.find(r=>r.table_name===table)?.has_firm_id===true})),records_read:0,records_changed:0},null,2));
}catch(error){console.error('Forecast evidence schema check failed:',error.code||'CHECK_FAILED');process.exitCode=1;}
finally{if(client){await client.query('ROLLBACK').catch(()=>{});client.release();}await pool.end();}
