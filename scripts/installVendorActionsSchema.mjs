import 'dotenv/config';
import fs from 'node:fs';
import {pool} from '../db/pool.js';
import {withVendorRead} from '../services/vendorReadBudget.js';
import {vendorSpendReadSql} from '../services/vendorSpendRead.js';
import {VENDOR_PAYEE_SQL} from '../services/vendorPayeeOpportunity.js';
const args=process.argv.slice(2);if(args.some(a=>a!=='--apply'))throw Error('Use optional --apply only.');
let client;
try{
  const apply=args.includes('--apply');
  await withVendorRead(pool,async db=>db.query(vendorSpendReadSql(VENDOR_PAYEE_SQL.replace('WHERE cycle=$4','WHERE false AND cycle=$4')),['','__schema_check_only__','',2026,26]));
  client=await pool.connect();
  await client.query(apply?'BEGIN':'BEGIN READ ONLY');
  await client.query("SET LOCAL statement_timeout='10s'");await client.query("SET LOCAL lock_timeout='2s'");
  await client.query('SELECT deal_id,firm_id,entity_kind,entity_key,reviewed_source FROM opportunity_entity_links WHERE false');
  await client.query('SELECT vendor_name,payee_name,cycle,state,payee_state,payee_city,payee_zip,category,purpose,committee_id,committee_name,disbursement_date,source_updated_at FROM vendor_fec_spend_read WHERE false');
  if(apply){await client.query('SELECT pg_advisory_xact_lock(70121313)');await client.query(fs.readFileSync(new URL('../db/migrations/20261213_vendor_payee_opportunities.sql',import.meta.url),'utf8'));await client.query('COMMIT');}
  else await client.query('ROLLBACK');
  console.log(JSON.stringify({ok:true,mode:apply?'schema_installed':'schema_preview',source_records_changed:0,opportunities_changed:0,note:apply?'Vendor payee reference type enabled. Existing opportunity data unchanged.':'Read-only checks passed. Use --apply to enable vendor payee research opportunities.'},null,2));
}catch(error){if(client)await client.query('ROLLBACK').catch(()=>{});console.error('Vendor action schema check failed:',error.code||'CHECK_FAILED');process.exitCode=1;}
finally{client?.release();await pool.end();}
