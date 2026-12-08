import {options,PAC_SCOPE} from '../services/pacCoverageProtocol.js';
let pool;
try{const config=options(process.argv.slice(2));if(!config.apply)console.log(JSON.stringify({mode:'preview',...config,scope:PAC_SCOPE,policy:'No credentials loaded, database connections or provider requests. --apply runs bounded collection.'},null,2));
else{await import('dotenv/config');pool=(await import('../db/pool.js')).pool;const {runPacCoverage}=await import('../services/pacCoverageWorker.js');const result=await runPacCoverage(pool,config,{onProgress:row=>console.log(JSON.stringify({progress:row}))});console.log(JSON.stringify(result,null,2));if(!result.ok)process.exitCode=1;}}
catch(error){console.error(JSON.stringify({ok:false,code:error.code||'PAC_RUN_FAILED'}));process.exitCode=1;}finally{if(pool)await pool.end();}
