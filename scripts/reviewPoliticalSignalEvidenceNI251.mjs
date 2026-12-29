import fs from "node:fs";
import {parseArgs,explicitCaseFirm,validateReview,preview,failure,runCase} from "../services/politicalSignalEvidenceClassification.mjs";
let pool,report,mode;
try{
 const a=parseArgs(process.argv.slice(2));mode=a.mode;
 if(mode==="preview")report=preview();
 else{
  const firmId=explicitCaseFirm(process.env.NI251_FIRM_ID);
  let review;
  if(a.file){
   const stat=fs.lstatSync(a.file);
   if(!stat.isFile()||stat.isSymbolicLink()||stat.size>32768)throw Object.assign(Error(),{code:"NI251_REVIEW_INVALID"});
   try{review=validateReview(JSON.parse(fs.readFileSync(a.file,"utf8").replace(/^\uFEFF/,"")))}catch{throw Object.assign(Error(),{code:"NI251_REVIEW_INVALID"})}
  }
  process.env.DOTENV_CONFIG_QUIET="true";
  const dotenv=(await import("dotenv")).default;dotenv.config({quiet:true});
  const connectionString=process.env.DATABASE_URL;
  if(!connectionString)throw Object.assign(Error(),{code:"NI251_DATABASE_CONFIG_REQUIRED"});
  const pg=(await import("pg")).default;
  const isRender=process.env.RENDER==="true"||process.env.NODE_ENV==="production"||connectionString.includes("render.com");
  pool=new pg.Pool({connectionString,ssl:isRender?{rejectUnauthorized:false}:false,max:1,connectionTimeoutMillis:5000,query_timeout:20000,idleTimeoutMillis:1000});
  pool.on("error",()=>{});
  report=await runCase(pool,{mode,firmId,review,expectedPlan:a.expectedPlan});
 }
}catch(e){report=failure(e,mode)}
finally{if(pool)try{await pool.end()}catch{report={...report,ok:false,pool_close_failed:true}}}
console.log(JSON.stringify(report,null,2));process.exitCode=report.ok?0:1;
