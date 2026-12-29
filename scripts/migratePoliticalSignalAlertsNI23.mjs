import {migrateAlerts,base,safeCode,fail} from "../services/politicalSignalAlertSchema.mjs";
const args=process.argv.slice(2),mode=args[0]?.slice(2),expectedPlan=args[1]?.startsWith("--expect-plan=")?args[1].slice(14):undefined;
let pool,report;
try{
 if(!["preview","apply","verify"].includes(mode)||args[0]!=="--"+mode||(mode==="apply"?args.length!==2||!/^[0-9a-f]{64}$/.test(expectedPlan||""):args.length!==1))fail("NI23_INVALID_ARGUMENT");
 process.env.DOTENV_CONFIG_QUIET="true";
 ({pool}=await import("../db/pool.js"));
 report=await migrateAlerts(pool,{mode,expectedPlan});
}catch(e){report={...base,ok:false,status:"alert_migration_stopped",code:safeCode(e),database_record_writes:0,schema_changes:0}}
finally{if(pool)try{await pool.end()}catch{report={...report,ok:false,pool_close_failed:true};}}
console.log(JSON.stringify(report,null,2));process.exitCode=report.ok?0:1;
