import 'dotenv/config';
import fs from 'node:fs';
import {pool} from '../db/pool.js';
const args=process.argv.slice(2);
if(args.some(a=>a!=='--apply'))throw Error('Only --apply is supported.');
const apply=args.includes('--apply');let client;
try{
 client=await pool.connect();await client.query(apply?'BEGIN':'BEGIN READ ONLY');
 await client.query("SET LOCAL statement_timeout='10s'");await client.query("SET LOCAL lock_timeout='2s'");
 await client.query('SELECT deal_id,firm_id,revision FROM public.opportunity_entity_links WHERE false');
 await client.query('SELECT id,firm_id,stage,notes,next_step FROM public.revenue_pipeline_deals WHERE false');
 const columns=await client.query("SELECT format_type(atttypid,atttypmod) AS type FROM pg_attribute WHERE attrelid='public.opportunity_entity_links'::regclass AND attname='stage_notes' AND NOT attisdropped");
 if(columns.rows.length&&columns.rows[0].type!=='jsonb')throw Error('INCOMPATIBLE_STAGE_NOTES_COLUMN');
 if(apply){
  await client.query('SELECT pg_advisory_xact_lock(70121616)');
  await client.query(fs.readFileSync(new URL('../db/migrations/20261216_opportunity_stage_notes.sql',import.meta.url),'utf8'));
  await client.query('SELECT stage_notes FROM public.opportunity_entity_links WHERE false');
  await client.query('COMMIT');
 }else await client.query('ROLLBACK');
 console.log(JSON.stringify({ok:true,mode:apply?'schema_installed':'schema_preview',existing_notes_changed:0,note:'Existing notes stay with the currently saved stage. No earlier stage history is inferred.'},null,2));
}catch(error){if(client)await client.query('ROLLBACK').catch(()=>{});console.error('Stage notes schema check failed:',error.code||'CHECK_FAILED');process.exitCode=1;}
finally{client?.release();await pool.end();}
