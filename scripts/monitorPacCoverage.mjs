import {PAC_MONITOR_SQL} from '../services/pacCoverageStatus.js';
import 'dotenv/config';
import {pool} from '../db/pool.js';
import {requirePacStorage} from '../services/pacCoverageWorker.js';
import {PAC_SCOPE} from '../services/pacCoverageProtocol.js';
let client;
try{client=await pool.connect();await client.query('BEGIN READ ONLY');await client.query("SET LOCAL statement_timeout='10s'");await requirePacStorage(client);
 const result=await client.query(PAC_MONITOR_SQL);
 console.log(JSON.stringify({ok:true,checked_at:new Date().toISOString(),cycles:result.rows,scope:PAC_SCOPE,policy:'Read-only job progress; no certification of full PAC or provider filing coverage.'},null,2));if(result.rows.some(row=>row.failed))process.exitCode=1;
}catch(error){console.error(JSON.stringify({ok:false,code:error.code||'PAC_MONITOR_FAILED'}));process.exitCode=1;}
finally{if(client){await client.query('ROLLBACK').catch(()=>{});client.release();}await pool.end();}
