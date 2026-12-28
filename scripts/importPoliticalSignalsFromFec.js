import "dotenv/config";
import { pool } from "../db/pool.js";
import { importPoliticalSignalsFromFec } from "../services/politicalSignalIngestion.service.js";
import { safeRouteCode } from "../services/politicalSignalIntegrity.mjs";

try {
 if(process.argv.length>3)throw new Error("Unexpected arguments");
 const result=await importPoliticalSignalsFromFec({
  firmId:process.env.FEC_SIGNAL_FIRM_ID,
  limit:process.argv[2]??process.env.FEC_SIGNAL_IMPORT_LIMIT
 });
 console.log(JSON.stringify(result,null,2));
 if(!result.ok)process.exitCode=1;
}catch(error){
 console.error(JSON.stringify({ok:false,code:safeRouteCode(error),source:"FEC"}));
 process.exitCode=1;
}finally{await pool.end();}
