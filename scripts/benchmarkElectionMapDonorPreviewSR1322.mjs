// Explicit, read-only timing smoke test. Never print donor rows, credentials,
// query parameters, or raw PostgreSQL errors.
import {performance} from "node:perf_hooks";
import {parseMapDonorQuery,readMapDonorPreview} from "../services/electionMapDonorPreview.mjs";
let pool;
const report={phase:"SR.1.3.2.2",database_writes:0,provider_requests:0,deployments:0};
try {
  if(process.argv.length!==3 || process.argv[2]!=="--audit") throw Object.assign(Error(),{code:"READ_ONLY_AUDIT_REQUIRED"});
  const query={state:process.env.SR1322_STATE,cycle:process.env.SR1322_CYCLE,candidate_id:process.env.SR1322_CANDIDATE_ID};
  parseMapDonorQuery(query);
  process.env.DOTENV_CONFIG_QUIET="true";
  await import("dotenv/config");
  ({pool}=await import("../db/pool.js"));
  const start=performance.now();
  try {
    const r=await readMapDonorPreview(pool,query);
    console.log(JSON.stringify({...report,ok:true,status:"preview_read_complete",elapsed_ms:Math.round(performance.now()-start),match_scope:r.match_scope,returned:r.returned,limit:r.limit,complete_inventory:r.complete_inventory},null,2));
  } catch(error) {
    console.log(JSON.stringify({...report,ok:false,status:"preview_read_failed",elapsed_ms:Math.round(performance.now()-start),code:error.code?.startsWith("MAP_DONOR_")?error.code:"PREVIEW_READ_FAILED"},null,2));
    process.exitCode=1;
  }
} catch(error) {
  console.log(JSON.stringify({...report,ok:false,status:"audit_stopped",code:["READ_ONLY_AUDIT_REQUIRED","INVALID_MAP_DONOR_SCOPE"].includes(error.code)?error.code:"AUDIT_STARTUP_FAILED"},null,2));
  process.exitCode=1;
} finally {if(pool) await pool.end();}
