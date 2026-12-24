import 'dotenv/config';
import pool from '../config/database.js';
import { FEC_TELEMETRY_VERSION,monitorConfig,readFecTelemetry } from '../services/fecCronTelemetry.mjs';
let client;
try {
 const config=monitorConfig();
 const {hours,dataDays}=config;
 const now=Date.now();
 client=await pool.connect();await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await client.query("SET LOCAL statement_timeout='15s'");
 const report={checked_at:new Date(now).toISOString(),fec_cron_telemetry_version:FEC_TELEMETRY_VERSION,monitored_fec_cycles:config.cycles,primary_fec_cycle:config.primaryCycle,alerts:[],warnings:[],jobs:{},fec_sync_by_cycle:{},unscoped_fec_telemetry:null,polling:{}};
 const fec=await readFecTelemetry(client,config,now);
 // Keep the existing jobs.fec-sync slot for the primary cycle; the new
 // per-cycle map and all-cycle alerts are authoritative for FEC health.
 report.jobs['fec-sync']=fec.primaryLatest;
 report.fec_sync_by_cycle=fec.byCycle;
 report.unscoped_fec_telemetry=fec.unknown;
 report.alerts.push(...fec.alerts);report.warnings.push(...fec.warnings);
 // Preserve polling checks and freshness policy independently of FEC.
 const exists=(await client.query('SELECT to_regclass($1) AS name',['public.polling_ingestion_runs'])).rows[0]?.name;
 if(!exists)report.alerts.push('polling: monitoring table unavailable');
 else{
  const latest=(await client.query('SELECT status,started_at,completed_at FROM polling_ingestion_runs ORDER BY started_at DESC LIMIT 1')).rows[0];
  report.jobs.polling=latest||null;
  if(!latest)report.alerts.push('polling: no recorded run');
  else{
   if(latest.status==='running'){
    const started=new Date(latest.started_at).getTime();
    if(!Number.isFinite(started)||now-started>config.maxMinutes*60000)report.alerts.push('polling: running beyond allowed runtime');
   }else if(!['complete','completed'].includes(latest.status))report.alerts.push(`polling: latest status ${latest.status}`);
   const last=(await client.query("SELECT MAX(completed_at) AS at FROM polling_ingestion_runs WHERE status='complete'")).rows[0]?.at;
   if(!last||now-new Date(last).getTime()>hours*3600000)report.alerts.push(`polling: successful run is missing or older than ${hours} hours`);
  }
 }
 const data=(await client.query(`SELECT temporal_scope, MAX(field_end) FILTER (WHERE field_end::date<=CURRENT_DATE) AS latest_survey,COUNT(*) FILTER (WHERE field_end::date>CURRENT_DATE) AS future_answers FROM polling_results GROUP BY temporal_scope`)).rows;
 report.polling=data;
 for(const row of data){if(row.temporal_scope==='unresolved')continue;if(!row.latest_survey||now-new Date(row.latest_survey).getTime()>dataDays*86400000)report.alerts.push(`${row.temporal_scope}: surveys missing or older than ${dataDays} days`);}
 console.log(JSON.stringify(report,null,2));if(report.alerts.length)process.exitCode=1;
} catch(error){console.error(JSON.stringify({status:'monitor_failed',fec_cron_telemetry_version:FEC_TELEMETRY_VERSION,message:'Monitoring could not complete; check database access and schema.'}));process.exitCode=1;}
finally{try{if(client)await client.query('ROLLBACK');}finally{client?.release();await pool.end();}}
