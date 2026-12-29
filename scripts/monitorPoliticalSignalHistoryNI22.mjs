import { base } from "../services/politicalSignalHistorySchema.mjs";
import { readHistory,HISTORY_LIMIT } from "../services/politicalSignalIngestionHistory.mjs";
import { positiveFirmId } from "../services/politicalSignalIntegrity.mjs";
let pool,report;
try{
 const args=process.argv.slice(2);
 if(args.length!==1||!["--preview","--audit"].includes(args[0]))throw Object.assign(Error("invalid"),{code:"NI22_HISTORY_ARGUMENT"});
 if(args[0]==="--preview")report={...base,ok:true,status:"history_read_plan_ready",database_connections:0,database_writes:0,ingestion_performed:false,live_history_read:false,firm_required:true,run_window_per_kind:HISTORY_LIMIT};
 else{
  process.env.DOTENV_CONFIG_QUIET="true";
  (await import("dotenv")).default.config({quiet:true});
  const firmId=positiveFirmId(process.env.NI22_FIRM_ID);
  ({pool}=await import("../db/pool.js"));
  report=await readHistory(pool,firmId);
 }
}catch(e){report={...base,ok:false,status:"history_read_stopped",code:["NI22_HISTORY_ARGUMENT","NI12_EXPLICIT_FIRM_REQUIRED","NI12_FIRM_NOT_FOUND","NI22_HISTORY_SCHEMA_INVALID","NI22_INVALID_HISTORY_ROW","NI22_INVALID_OUTCOME","NI22_TRANSACTION_MISMATCH","NI22_ROLLBACK_FAILED"].includes(e?.code)?e.code:"NI22_HISTORY_READ_FAILED",database_writes:0,ingestion_performed:false,live_history_read:false};}
finally{if(pool)try{await pool.end()}catch{if(report)report.pool_close_failed=true;}}
console.log(JSON.stringify(report,null,2));process.exitCode=report.ok&&!report.pool_close_failed?0:1;
