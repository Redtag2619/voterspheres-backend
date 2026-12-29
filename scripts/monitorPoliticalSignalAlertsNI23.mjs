import {base,fail,safeCode} from "../services/politicalSignalAlertSchema.mjs";
import {parseArgs,parsePolicy,explicitFirm,previewReport,monitorAlerts} from "../services/politicalSignalAlertMonitor.mjs";
let pool,report;
try{
 const args=parseArgs(process.argv.slice(2));
 if(args.mode==="preview")report=previewReport();
 else{
  process.env.DOTENV_CONFIG_QUIET="true";
  const dotenv=(await import("dotenv")).default;dotenv.config({quiet:true});
  const firmId=explicitFirm(process.env.NI23_FIRM_ID),policy=parsePolicy(process.env);
  const connectionString=process.env.DATABASE_URL;if(!connectionString)fail("NI23_DATABASE_CONFIG_REQUIRED");
  const pg=(await import("pg")).default;
  const isRender=process.env.RENDER==="true"||process.env.NODE_ENV==="production"||connectionString.includes("render.com");
  pool=new pg.Pool({connectionString,ssl:isRender?{rejectUnauthorized:false}:false,max:2,connectionTimeoutMillis:5000,query_timeout:20000,idleTimeoutMillis:1000});
  pool.on("error",()=>{});
  let fetchFeed;
  if(args.probe){const axios=(await import("axios")).default;fetchFeed=(url,options)=>axios.get(url,options);}
  report=await monitorAlerts(pool,{...args,firmId,policy,fetchFeed});
 }
}catch(e){report={...base,ok:false,status:"alert_monitor_stopped",code:safeCode(e),alert_records_written:0,database_writes:0,provider_requests:0,exit_code:1}}
finally{if(pool)try{await pool.end()}catch{report={...report,ok:false,pool_close_failed:true,exit_code:1}}}
console.log(JSON.stringify(report,null,2));process.exitCode=report.exit_code??(report.ok?0:1);
