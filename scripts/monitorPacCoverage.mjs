import 'dotenv/config';
import {pool} from '../db/pool.js';
import {requirePacStorage} from '../services/pacCoverageWorker.js';
import {PAC_SCOPE} from '../services/pacCoverageProtocol.js';
let client;
try{client=await pool.connect();await client.query('BEGIN READ ONLY');await client.query("SET LOCAL statement_timeout='10s'");await requirePacStorage(client);
 const result=await client.query(`SELECT cycle,COUNT(*)::int AS queued,COUNT(*) FILTER(WHERE phase='finished')::int AS finished,COUNT(*) FILTER(WHERE phase<>'finished' AND last_error IS NULL)::int AS in_progress,COUNT(*) FILTER(WHERE last_error IS NOT NULL)::int AS failed,COUNT(*) FILTER(WHERE published_scan_id IS NOT NULL)::int AS published,MIN(published_at) AS oldest_publication,MAX(updated_at) AS latest_progress FROM pac_coverage_jobs GROUP BY cycle ORDER BY cycle`);
 console.log(JSON.stringify({ok:true,checked_at:new Date().toISOString(),cycles:result.rows,scope:PAC_SCOPE,policy:'Read-only job progress; no certification of full PAC or provider filing coverage.'},null,2));if(result.rows.some(row=>row.failed))process.exitCode=1;
}catch(error){console.error(JSON.stringify({ok:false,code:error.code||'PAC_MONITOR_FAILED'}));process.exitCode=1;}
finally{if(client){await client.query('ROLLBACK').catch(()=>{});client.release();}await pool.end();}
