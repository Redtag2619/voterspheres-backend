// Operator CLI. No HTTP route. Private review only by explicit flag.
import {parseArgs,explicitFirm,previewReport,readQuality,failureReport} from "../services/politicalSignalDataQuality.mjs";
let pool,report;
try{
 const args=parseArgs(process.argv.slice(2));
 if(args.mode==="preview")report=previewReport();
 else{
  // Explicit firm scope is required before loading credentials or connecting.
  const firm=explicitFirm(process.env.NI25_FIRM_ID);
  process.env.DOTENV_CONFIG_QUIET="true";
  const dotenv=(await import("dotenv")).default;
  dotenv.config({quiet:true});
  const connectionString=process.env.DATABASE_URL;
  if(!connectionString)throw Object.assign(Error("NI25_DATABASE_CONFIG_REQUIRED"),{code:"NI25_DATABASE_CONFIG_REQUIRED"});
  const pg=(await import("pg")).default;
  const isRender=process.env.RENDER==="true"||process.env.NODE_ENV==="production"||connectionString.includes("render.com");
  pool=new pg.Pool({connectionString,ssl:isRender?{rejectUnauthorized:false}:false,max:1,connectionTimeoutMillis:5000,query_timeout:20000,idleTimeoutMillis:1000});
  pool.on("error",()=>{});
  report=await readQuality(pool,firm,args);
 }
}catch(e){report=failureReport(e);}
finally{if(pool)try{await pool.end()}catch{report=failureReport({code:"NI25_STARTUP_FAILED"});}}
console.log(JSON.stringify(report,null,2));
process.exitCode=report.ok?(report.index?.verified===false?2:0):1;
