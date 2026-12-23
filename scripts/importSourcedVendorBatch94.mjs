import {readFileSync} from 'node:fs';
import {runBatch94,validateInputs} from '../services/sourcedVendorBatch94.js';
const args=process.argv.slice(2);
const json=p=>JSON.parse(readFileSync(new URL(p,import.meta.url),'utf8').replace(/^\uFEFF/,''));
let pool;
try{
 const apply=args.includes('--apply'), hashes=args.filter(a=>/^--expected-plan=[a-f0-9]{64}$/.test(a));
 if(args.length!==Number(apply)+hashes.length||hashes.length!==Number(apply))
   throw Error('Use a read-only preview (no arguments) or --apply --expected-plan=<fresh SHA-256>.');
 const base=json('../data/sourcedVendorImport.json'),prior=json('../data/sourcedVendorImportBatch68.json'),batch69=json('../data/sourcedVendorImportBatch69.json'),batch70=json('../data/sourcedVendorImportBatch70.json'),batch71=json('../data/sourcedVendorImportBatch71.json'),batch72=json('../data/sourcedVendorImportBatch72.json'),batch73=json('../data/sourcedVendorImportBatch73.json'),batch74=json('../data/sourcedVendorImportBatch74.json'),batch75=json('../data/sourcedVendorImportBatch75.json'),batch76=json('../data/sourcedVendorImportBatch76.json'),batch77=json('../data/sourcedVendorImportBatch77.json'),batch78=json('../data/sourcedVendorImportBatch78.json'),batch79=json('../data/sourcedVendorImportBatch79.json'),batch80=json('../data/sourcedVendorImportBatch80.json'),batch81=json('../data/sourcedVendorImportBatch81.json'),batch82=json('../data/sourcedVendorImportBatch82.json'),batch83=json('../data/sourcedVendorImportBatch83.json'),batch84=json('../data/sourcedVendorImportBatch84.json'),batch85=json('../data/sourcedVendorImportBatch85.json'),batch86=json('../data/sourcedVendorImportBatch86.json'),batch87=json('../data/sourcedVendorImportBatch87.json'),batch88=json('../data/sourcedVendorImportBatch88.json'),batch89=json('../data/sourcedVendorImportBatch89.json'),batch90=json('../data/sourcedVendorImportBatch90.json'),batch91=json('../data/sourcedVendorImportBatch91.json'),batch92=json('../data/sourcedVendorImportBatch92.json'),batch93=json('../data/sourcedVendorImportBatch93.json'),batch=json('../data/sourcedVendorImportBatch94.json');
 validateInputs(base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch75,batch76,batch77,batch78,batch79,batch80,batch81,batch82,batch83,batch84,batch85,batch86,batch87,batch88,batch89,batch90,batch91,batch92,batch93,batch);
 const db=await import('../db/pool.js');pool=db.pool??db.default?.pool??db.default;
 console.log(JSON.stringify(await runBatch94(pool,base,prior,batch69,batch70,batch71,batch72,batch73,batch74,batch75,batch76,batch77,batch78,batch79,batch80,batch81,batch82,batch83,batch84,batch85,batch86,batch87,batch88,batch89,batch90,batch91,batch92,batch93,batch,{apply,expectedPlan:hashes[0]?.slice(16)}),null,2));
}catch(error){
 console.error(JSON.stringify({ok:false,code:error.code||'BATCH94_IMPORT_FAILED',error:error.message},null,2));
 process.exitCode=1;
}finally{await pool?.end();}
