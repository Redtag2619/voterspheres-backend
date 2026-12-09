import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {nationalVendorOptions,NATIONAL_VENDOR_POLICY,fail} from '../services/nationalVendorCollectionProtocol.js';
let client,pool;
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
try{
 const config=nationalVendorOptions(process.argv.slice(2));let output=null;
 if(config.output){output=path.resolve(root,config.output);const relative=path.relative(path.join(root,'diagnostics'),output);if(!relative||relative.startsWith('..')||path.isAbsolute(relative)||!output.endsWith('.json'))throw fail('OUTPUT_MUST_BE_DIAGNOSTICS_JSON');
  try{await fs.access(output);throw fail('OUTPUT_ALREADY_EXISTS');}catch(e){if(e.code!=='ENOENT')throw e;}}
 let report;
 if(config.mode==='preview')report={ok:true,mode:'preview',cycles:config.cycles,requests:config.requests,pages_per_cycle:config.pages,per_page:100,scope:'national',lane:'vendors',archive_only:true,policy:'No credentials loaded, database connections, provider requests or writes. --check-storage returns a read-only plan; --apply requires its exact plan.'};
 else{
  await import('dotenv/config');pool=(await import('../db/pool.js')).pool;
  const {nationalVendorPreflight,collectionSourceFingerprints,runNationalVendorCollection}=await import('../services/nationalVendorCollection.js');
  if(config.mode==='check-storage'){client=await pool.connect();report=await nationalVendorPreflight(client,config,await collectionSourceFingerprints());client.release();client=null;}
  else report=await runNationalVendorCollection(pool,config,{onProgress:progress=>console.log(JSON.stringify({progress}))});
 }
 report.checked_at=new Date().toISOString();report.database_writes_allowed=config.mode==='apply';
 if(output){await fs.mkdir(path.dirname(output),{recursive:true});await fs.writeFile(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({output,...report},null,2));}else console.log(JSON.stringify(report,null,2));
 if(!report.ok)process.exitCode=1;
}catch(e){console.error(JSON.stringify({ok:false,code:/^[A-Z_0-9]+$/.test(e.code||'')?e.code:'NATIONAL_VENDOR_COLLECTION_FAILED',policy:NATIONAL_VENDOR_POLICY}));process.exitCode=1;}
finally{if(client)client.release();if(pool)await pool.end();}
