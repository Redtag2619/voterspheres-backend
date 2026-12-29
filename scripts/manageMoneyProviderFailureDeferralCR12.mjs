// Local operator CLI: no ingestion, provider request, reset, resume, or supersession.
import {BASE,parseArgs,manageDeferral,safeCode} from '../services/moneyProviderFailureDeferralCR12.js';
let pool,report;
try{
 const args=parseArgs(process.argv.slice(2));
 process.env.DOTENV_CONFIG_QUIET='true';
 const dotenv=(await import('dotenv')).default;
 dotenv.config({quiet:true});
 ({pool}=await import('../db/pool.js'));
 report=await manageDeferral(pool,args);
}catch(e){report={...BASE,ok:false,status:'cr12_deferral_stopped',code:safeCode(e),database_connections:null,schema_changes:null,deferral_records_written:null};}
finally{if(pool)try{await pool.end()}catch{report={...BASE,ok:false,status:'cr12_shutdown_outcome_uncertain',code:'CR12_STARTUP_FAILED',schema_changes:null,deferral_records_written:null};}}
console.log(JSON.stringify(report,null,2));
process.exitCode=report.ok?0:1;
