import {repairCandidateWebsite} from '../services/candidateWebsiteRepair.js';
let apply=false,plan=null;
for(const arg of process.argv.slice(2)){
 if(arg==='--apply')apply=true;
 else if(/^--plan=[a-f0-9]{64}$/.test(arg))plan=arg.slice(7);
 else throw Error('Only --apply and --plan=<reviewed-hash> supported.');
}
if(apply&&!plan)throw Error('Reviewed preview plan required before apply.');
await import('dotenv/config');
const {pool}=await import('../db/pool.js');
let client;
try{client=await pool.connect();console.log(JSON.stringify(await repairCandidateWebsite(client,{apply,plan}),null,2));}
catch(error){console.error(JSON.stringify({ok:false,code:['WEBSITE_REPAIR_PROTECTION_FAILED','UNEXPECTED_REPAIR_DESTINATION','PREVIEW_CHANGED','WEBSITE_REPAIR_BLOCKED'].includes(error.message)?error.message:error.code||'WEBSITE_REPAIR_FAILED'}));process.exitCode=1;}
finally{client?.release();await pool.end();}
