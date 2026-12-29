// Operator CLI. --preview never loads credentials. --audit is DB read-only.
// Optional --probe-feeds contacts only the already approved RSS allowlist.
import { parseArgs, explicitFirm, previewReport, readInventory, probeFeeds, buildReport, failureReport } from "../services/politicalSignalReliability.mjs";
let pool,report;
try{
 const args=parseArgs(process.argv.slice(2));
 if(args.mode==="preview")report=previewReport();
 else{
  process.env.DOTENV_CONFIG_QUIET="true";
  const dotenv=(await import("dotenv")).default;
  dotenv.config({quiet:true});
  const firm=explicitFirm(process.env.NI21_FIRM_ID);
  const connectionString=process.env.DATABASE_URL;
  if(!connectionString)throw Object.assign(Error("Database configuration required"),{code:"NI21_DATABASE_CONFIG_REQUIRED"});
  const pg=(await import("pg")).default;
  // Same established deployment SSL convention as db/pool.js; dedicated bounded pool.
  const isRender=process.env.RENDER==="true"||process.env.NODE_ENV==="production"||connectionString.includes("render.com");
  pool=new pg.Pool({connectionString,ssl:isRender?{rejectUnauthorized:false}:false,max:1,connectionTimeoutMillis:5000,query_timeout:20000,idleTimeoutMillis:1000});
  pool.on("error",()=>{}); // do not print connection identifiers or credentials
  const snapshot=await readInventory(pool,firm);
  await pool.end();pool=null;
  let probes=null;
  if(args.probe){
   const axios=(await import("axios")).default;
   probes=await probeFeeds((url,options)=>axios.get(url,options));
  }
  report=buildReport(snapshot,probes);
 }
}catch(e){report=failureReport(e);}
finally{
 if(pool)try{await pool.end()}catch{report=failureReport({code:"NI21_STARTUP_FAILED"})}
}
console.log(JSON.stringify(report,null,2));
process.exitCode=report.exit_code??(report.ok?0:1);
