import 'dotenv/config';import fs from 'node:fs';import {pool} from '../db/pool.js';
const args=process.argv.slice(2);if(args.some(v=>v!=='--apply'))throw Error('Only optional --apply is supported.');let client;
try{
 const apply=args.includes('--apply');client=await pool.connect();await client.query(apply?'BEGIN':'BEGIN READ ONLY');
 await client.query("SET LOCAL statement_timeout='10s'");await client.query("SET LOCAL lock_timeout='2s'");
 await client.query('SELECT id,email,full_name,contact_name,firm_name,is_beta_approved,has_pending_invite,has_converted_user,invite_link,stage,status,updated_at FROM enterprise_leads WHERE false');
 await client.query('SELECT id,email,role FROM users WHERE false');
 if(apply){await client.query('SELECT pg_advisory_xact_lock(70121317)');await client.query(fs.readFileSync(new URL('../db/migrations/20261213_postmark_lead_email.sql',import.meta.url),'utf8'));}
 const existing=await client.query("SELECT to_regclass('public.beta_access_approvals') AS approvals,to_regclass('public.enterprise_lead_email_events') AS events");
 if(existing.rows[0]?.approvals)await client.query('SELECT email,domain,access_type,is_active,approved_by_user_id,approved_by_email,notes,created_at,updated_at FROM beta_access_approvals WHERE false');
 if(existing.rows[0]?.events)await client.query('SELECT id,lead_id,actor_user_id,request_id,request_hash,purpose,recipient_email,subject,email_status,provider_message_id,error_code,reviewed_by_user_id,review_note,created_at,completed_at FROM enterprise_lead_email_events WHERE false');
 await client.query(apply?'COMMIT':'ROLLBACK');
 console.log(JSON.stringify({ok:true,mode:apply?'schema_installed':'schema_preview',emails_sent:0,existing_leads_changed:0,note:apply?'Email-attempt storage and existing beta-approval schema are ready. No access approvals or emails were created.':'Read-only checks passed. Run with --apply to prepare email-attempt storage.'},null,2));
}catch(e){if(client)await client.query('ROLLBACK').catch(()=>{});console.error('Postmark lead email schema check failed:',e.code||'CHECK_FAILED');process.exitCode=1;}
finally{client?.release();await pool.end();}
