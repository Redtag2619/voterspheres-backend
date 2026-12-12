import 'dotenv/config';
import fs from 'node:fs';
import {pool} from '../db/pool.js';
const args=process.argv.slice(2);
if(args.some(a=>a!=='--apply'))throw Error('Only --apply is supported.');
const apply=args.includes('--apply');
let client;
try{
  client=await pool.connect();
  await client.query(apply?'BEGIN':'BEGIN READ ONLY');
  await client.query("SET LOCAL statement_timeout='10s'");
  await client.query("SET LOCAL lock_timeout='2s'");
  // Validate all columns used by writes without reading client records.
  for(const sql of [
    'SELECT id,firm_id,title,organization,contact_name,email,phone,state,office,party,source,stage,value,probability,next_step,notes,candidate_id,updated_at FROM revenue_pipeline_deals WHERE false',
    'SELECT id,firm_id,is_active,first_name,last_name,email FROM users WHERE false',
    'SELECT id,firm_id,name FROM workspaces WHERE false',
    'SELECT id,title,description,source,state,office,priority,status,assigned_to_user_id,created_by_user_id,firm_id,workspace_id,metadata,created_at,updated_at FROM public.tasks WHERE false',
    'SELECT id,title,firm_id,workspace_id,metadata FROM public.operational_tasks WHERE false',
    'SELECT id FROM candidates WHERE false',
    'SELECT candidate_id FROM candidate_profiles WHERE false',
    'SELECT id FROM consultants WHERE false','SELECT id FROM vendors WHERE false'
  ])await client.query(sql);
  if(apply){
    await client.query('SELECT pg_advisory_xact_lock(70121212)');
    await client.query(fs.readFileSync(new URL('../db/migrations/20261212_opportunity_workflow.sql',import.meta.url),'utf8'));
    await client.query('SELECT deal_id,firm_id,entity_kind,entity_key,owner_user_id,workspace_id,created_by_user_id,reviewed_source,revision FROM opportunity_entity_links WHERE false');
    await client.query('COMMIT');
  }else await client.query('ROLLBACK');
  console.log(JSON.stringify({ok:true,mode:apply?'schema_installed':'schema_preview',source_records_changed:0,note:apply?'Source-link table installed. Existing deals and research records unchanged.':'Read-only checks passed. Run with --apply to add the source-link table.'},null,2));
}catch(error){if(client)await client.query('ROLLBACK').catch(()=>{});console.error('Opportunity schema check failed:',error.code||'CHECK_FAILED');process.exitCode=1;}
finally{client?.release();await pool.end();}
