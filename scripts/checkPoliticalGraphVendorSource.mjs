import 'dotenv/config';
import {pool} from '../db/pool.js';
import {readPublicVendorGraph} from '../services/politicalGraphVendorResearch.service.js';
const args=process.argv.slice(2);const cycle=args[0]?.startsWith('--cycle=')?args[0].slice(8):'2026';
try {
 if(args.length>1||(args.length&&!args[0].startsWith('--cycle=')))throw Error('Use optional --cycle=2026.');
 const result=await readPublicVendorGraph(cycle);
 console.log(JSON.stringify({ok:result.source.status==='available',mode:'read_only_saved_vendor_check',cycle,source:result.source,records_changed:0,provider_calls:0},null,2));
 if(result.source.status!=='available')process.exitCode=1;
} catch(error){console.error(error.message);process.exitCode=1;}finally{await pool.end();}
