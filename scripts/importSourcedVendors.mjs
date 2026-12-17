import 'dotenv/config';import fs from 'node:fs';import path from 'node:path';
import {pool} from '../db/pool.js';import {runSourcedVendorImport} from '../services/sourcedVendorImport.js';
const args=process.argv.slice(2);const apply=args.includes('--apply'),expectedPlan=args.find(a=>a.startsWith('--expected-plan='))?.slice(16),output=args.find(a=>a.startsWith('--output='))?.slice(9);
let completed;
try{
 if(output&&fs.existsSync(output))throw Error('Output already exists. Choose a new output filename.');
 if(args.some(a=>a!=='--apply'&&!a.startsWith('--expected-plan=')&&!a.startsWith('--output=')))throw Error('Unknown argument.');
 const manifest=JSON.parse(fs.readFileSync(new URL('../data/sourcedVendorImport.json',import.meta.url),'utf8'));
 const result=completed=await runSourcedVendorImport(pool,manifest,{apply,expectedPlan});
 if(output){fs.mkdirSync(path.dirname(path.resolve(output)),{recursive:true});fs.writeFileSync(output,JSON.stringify({result,profiles:manifest.profiles},null,2),{flag:'wx'});}
 console.log(JSON.stringify({...result,actions:result.actions.map(({external_id,name,action,reason,existing_id,inserted_id,collision_ids})=>({external_id,name,action,reason,existing_id,inserted_id,collision_ids})),output:output||null},null,2));
}catch(error){console.error(JSON.stringify({ok:false,code:error.code||'SOURCED_VENDOR_IMPORT_FAILED',error:error.message,note:completed?'Database step completed; reporting failed. Run a fresh preview before retrying.':'Database errors roll back the whole transaction.'},null,2));process.exitCode=1;}
finally{await pool.end();}
