// Direct, auditable Render Cron entry point; no inline eval or shell chaining.
import {parseArgs,explicitFirm,configPolicy,previewReport,startupFailure,runScheduledMonitor} from "../services/politicalSignalScheduledMonitor.mjs";
let pool,report;
try{
 const args=parseArgs(process.argv.slice(2));
 if(args.mode==="preview")report=previewReport();
 else{
  const firmId=explicitFirm(process.env.NI26_FIRM_ID);
  // Invalid arguments and missing explicit tenant fail before loading credentials.
  process.env.DOTENV_CONFIG_QUIET="true";
  (await import("dotenv")).default.config({quiet:true});
  const policy=configPolicy(process.env);
  const connectionString=process.env.DATABASE_URL;
  if(!connectionString)throw Object.assign(Error(),{code:"NI26_DATABASE_CONFIG_REQUIRED"});
  const pg=(await import("pg")).default;
  const isRender=process.env.RENDER==="true"||process.env.NODE_ENV==="production"||connectionString.includes("render.com");
  // Same deployment SSL convention as NI21/NI23. No raw DB errors logged.
  pool=new pg.Pool({connectionString,ssl:isRender?{rejectUnauthorized:false}:false,max:3,connectionTimeoutMillis:5000,query_timeout:20000,idleTimeoutMillis:1000});
  pool.on("error",()=>{});
  let fetchFeed;
  if(args.probe){const axios=(await import("axios")).default;fetchFeed=(url,options)=>axios.get(url,options)}
  report=await runScheduledMonitor(pool,{...args,firmId,policy,fetchFeed});
 }
}catch(e){report=startupFailure(e?.code)}
finally{
 if(pool)try{await pool.end()}catch{
  report={...report,ok:false,execution_completed:false,status:"scheduled_monitor_stopped",code:"NI26_POOL_CLOSE_FAILED",exit_code:1};
 }
}
console.log(JSON.stringify(report,null,2));process.exitCode=report.exit_code;
