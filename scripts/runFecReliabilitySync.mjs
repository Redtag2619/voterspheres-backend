import 'dotenv/config';
import pool from '../config/database.js';
import { syncFundraisingFromFec } from '../services/fec.service.js';
import { normalizeFederalElectionCycle } from '../utils/electionCycle.js';
import { FEC_TELEMETRY_VERSION,runningSummary,failedSummary,finalSummary,finalDisposition,safeFailureCode,safeProviderStatus } from '../services/fecCronTelemetry.mjs';
const cycleArg=process.argv.find(arg=>arg.startsWith('--cycle='))?.slice(8);
let client,locked=false,runId,heartbeat,cycle=null;
try {
  cycle=normalizeFederalElectionCycle(cycleArg??process.env.FEC_DEFAULT_CYCLE??2026,{fieldName:'cycle'});
  client=await pool.connect();
  const connectionFailed = () => {
    console.error(JSON.stringify({
      job:'fec-sync',cycle,run_id:runId??null,status:'failed',
      fec_cron_telemetry_version:FEC_TELEMETRY_VERSION,
      code:'DB_LOCK_CONNECTION_LOST',
      message:'Database lock connection lost. Sync stopped; inspect telemetry before retrying.'
    }));
    // The lock connection is no longer reliable. Never continue ingestion or
    // reacquire it here. An already recorded run remains cycle-scoped running.
    process.exit(1);
  };
  client.on('error', connectionFailed);
  heartbeat = setInterval(() => {
    client.query('SELECT 1').catch(connectionFailed);
  }, 20000);
  locked=(await client.query("SELECT pg_try_advisory_lock(hashtextextended('voterspheres:fec-sync',0)) AS acquired")).rows[0]?.acquired===true;
  if(!locked) throw new Error('Another reliability FEC sync holds the job lock.');
  runId=(await client.query("INSERT INTO production_job_runs(job_name,status,summary) VALUES ('fec-sync','running',$1::jsonb) RETURNING id",[JSON.stringify(runningSummary(cycle))])).rows[0].id;
  const result=await syncFundraisingFromFec({cycle,syncContacts:false});
  if(result?.ok!==true) throw new Error('FEC service returned an incomplete result.');
  const disposition=finalDisposition(result);
  const status=disposition.status;
  await client.query('UPDATE production_job_runs SET status=$2,completed_at=NOW(),summary=$3::jsonb WHERE id=$1',[runId,status,JSON.stringify(finalSummary(cycle,result))]);
  console.log(JSON.stringify({job:'fec-sync',run_id:runId,cycle,status,fec_cron_telemetry_version:FEC_TELEMETRY_VERSION,result,contacts:'not implemented; intentionally disabled'},null,2));
  if(disposition.exitCode) process.exitCode=disposition.exitCode;
} catch(error) {
  if(runId)await client.query("UPDATE production_job_runs SET status='failed',completed_at=NOW(),summary=$2::jsonb WHERE id=$1",[runId,JSON.stringify(failedSummary(cycle,error))]).catch(()=>{});
  console.error(JSON.stringify({job:'fec-sync',cycle,run_id:runId??null,status:'failed',fec_cron_telemetry_version:FEC_TELEMETRY_VERSION,code:safeFailureCode(error),provider_status:safeProviderStatus(error),message:'Sync failed; inspect configuration, quota and application logs. No credentials logged.'}));
  process.exitCode=1;
} finally {
  clearInterval(heartbeat);
  try{if(locked)await client.query("SELECT pg_advisory_unlock(hashtextextended('voterspheres:fec-sync',0))");}
  finally{client?.release();await pool.end();}
}
