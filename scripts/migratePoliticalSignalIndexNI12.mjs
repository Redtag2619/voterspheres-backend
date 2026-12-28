// Explicit operator-only DB action; preview and verify are read-only.
import { runIndexMigration } from "../services/politicalSignalIndexMigration.mjs";
const args=process.argv.slice(2);
const mode=args[0]?.replace(/^--/,"");
const expected=args.length===2&&args[1].startsWith("--expect-plan=")?args[1].slice(14):undefined;
if(!["preview","apply","verify"].includes(mode)||args[0]!==`--${mode}`||
   (mode==="apply"?(args.length!==2||!/^[0-9a-f]{64}$/.test(expected||"")):args.length!==1)){
 console.log(JSON.stringify({phase:"NI.1.2",ok:false,code:"NI12_MIGRATION_INVALID_ARGUMENT"}));process.exitCode=1;
}else{
 process.env.DOTENV_CONFIG_QUIET="true";
 let pool;
 try{
  ({pool}=await import("../db/pool.js"));
  const result=await runIndexMigration(pool,{mode,expectedPlan:expected});
  console.log(JSON.stringify(result,null,2));
  if(!result.ok)process.exitCode=1;
 }catch{
  console.log(JSON.stringify({phase:"NI.1.2",ok:false,code:"NI12_MIGRATION_STARTUP_FAILED"}));
  process.exitCode=1;
 }finally{if(pool)await pool.end();}
}
