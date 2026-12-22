import {readFileSync} from 'node:fs';
import {runBatch71,validateInputs} from '../services/sourcedVendorBatch71.js';
const args=process.argv.slice(2);
const json=p=>JSON.parse(readFileSync(new URL(p,import.meta.url),'utf8').replace(/^\uFEFF/,''));
let pool;
try{
 const apply=args.includes('--apply'), hashes=args.filter(a=>/^--expected-plan=[a-f0-9]{64}$/.test(a));
 if(args.length!==Number(apply)+hashes.length||hashes.length!==Number(apply))
   throw Error('Use a read-only preview (no arguments) or --apply --expected-plan=<fresh SHA-256>.');
 const base=json('../data/sourcedVendorImport.json'),prior=json('../data/sourcedVendorImportBatch68.json'),batch69=json('../data/sourcedVendorImportBatch69.json'),batch70=json('../data/sourcedVendorImportBatch70.json'),batch=json('../data/sourcedVendorImportBatch71.json');
 validateInputs(base,prior,batch69,batch70,batch);
 const db=await import('../db/pool.js');pool=db.pool??db.default?.pool??db.default;
 console.log(JSON.stringify(await runBatch71(pool,base,prior,batch69,batch70,batch,{apply,expectedPlan:hashes[0]?.slice(16)}),null,2));
}catch(error){
 console.error(JSON.stringify({ok:false,code:error.code||'BATCH71_IMPORT_FAILED',error:error.message},null,2));
 process.exitCode=1;
}finally{await pool?.end();}
