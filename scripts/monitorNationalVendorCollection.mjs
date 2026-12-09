import 'dotenv/config';
import {pool} from '../db/pool.js';
let client;
try{
 client=await pool.connect();await client.query('BEGIN READ ONLY');await client.query("SET LOCAL statement_timeout='15s'");
 const scopes=(await client.query(`SELECT c.cycle,c.scope_key,c.active_scan_id::text,c.published_scan_id::text,c.published_at,
 s.status AS active_status,s.pages,s.records,s.last_error,s.cutoff::text,s.updated_at
 FROM public.money_import_checkpoints c LEFT JOIN public.money_import_scans s ON s.id=c.active_scan_id
 WHERE c.lane='vendors' AND c.scope_key='national' ORDER BY c.cycle LIMIT 50`)).rows;
 const holds=(await client.query("SELECT cycle,scope_key,held_at,reason FROM public.money_import_scope_holds WHERE lane='vendors' ORDER BY cycle,scope_key LIMIT 100")).rows;
 console.log(JSON.stringify({ok:!scopes.some(s=>s.last_error),checked_at:new Date().toISOString(),scopes:scopes.map(s=>({...s,archive_status:s.active_status==='publishing'?'archive_complete_awaiting_publication':s.active_status})),vendor_holds:holds,
  policy:'Read-only national vendor archival progress. Staged records are not dashboard publications. Holds, paused scans and unavailable periods are not zero-payment or complete-coverage claims.'},null,2));
 if(scopes.some(s=>s.last_error))process.exitCode=1;
}catch(e){console.error(JSON.stringify({ok:false,code:/^[A-Z_0-9]+$/.test(e.code||'')?e.code:'NATIONAL_VENDOR_MONITOR_FAILED'}));process.exitCode=1;}
finally{if(client){await client.query('ROLLBACK').catch(()=>{});client.release();}await pool.end();}
