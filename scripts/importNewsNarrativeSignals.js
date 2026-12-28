import "dotenv/config";
import { pool } from "../db/pool.js";
import { importNewsNarrativeSignals } from "../services/newsNarrativeIngestion.service.js";
import { safeRouteCode } from "../services/politicalSignalIntegrity.mjs";

try {
 if(process.argv.length>3)throw new Error("Unexpected arguments");
 const result=await importNewsNarrativeSignals({
  firmId:process.env.NEWS_SIGNAL_FIRM_ID,
  limitPerFeed:process.argv[2]??process.env.NEWS_SIGNAL_LIMIT
 });
 console.log(JSON.stringify(result,null,2));
 if(!result.ok)process.exitCode=1;
}catch(error){
 console.error(JSON.stringify({ok:false,code:safeRouteCode(error),source:"News Narrative"}));
 process.exitCode=1;
}finally{await pool.end();}
