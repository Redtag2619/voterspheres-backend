import { migrateHistory,base } from "../services/politicalSignalHistorySchema.mjs";
const args=process.argv.slice(2),mode=args[0]?.slice(2);
const expectedPlan=args[1]?.startsWith("--expect-plan=")?args[1].slice(14):undefined;
let pool,report;
try{
 if(!["preview","apply","verify"].includes(mode)||args[0]!=="--"+mode||(mode==="apply"?args.length!==2||!/^[0-9a-f]{64}$/.test(expectedPlan||""):args.length!==1))
  throw Object.assign(Error("invalid"),{code:"NI22_MIGRATION_INVALID_ARGUMENT"});
 process.env.DOTENV_CONFIG_QUIET="true";
 ({pool}=await import("../db/pool.js"));
 report=await migrateHistory(pool,{mode,expectedPlan});
}catch(e){
 report={...base,ok:false,status:"history_migration_stopped",code:e?.code==="NI22_MIGRATION_INVALID_ARGUMENT"?e.code:"NI22_MIGRATION_STARTUP_FAILED",database_record_writes:0,schema_changes:0};
}finally{if(pool)try{await pool.end()}catch{if(report)report.pool_close_failed=true;}}
console.log(JSON.stringify(report,null,2));process.exitCode=report.ok&&!report.pool_close_failed?0:1;
