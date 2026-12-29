import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const base={phase:"SR.1.2",release_revision:"R2",database_writes:0,role_changes:0,deployments:0,authorization_to_deploy:false};
const privileged=new Set(["platform_admin","super_admin"]);
export async function auditOwner(pool,email,firmId){
 const address=String(email||"").trim().toLowerCase();
 const firm=String(firmId||"").trim();
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)||address.length>254||!/^[1-9]\d*$/.test(firm)||!Number.isSafeInteger(Number(firm)))return {...base,ok:false,status:"owner_preflight_stopped",code:"OWNER_SCOPE_REQUIRED"};
 let client,open=false,destroy=false,report;
 try{
  client=await pool.connect();
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");open=true;
  await client.query("SET LOCAL statement_timeout = '10s'");
  const ro=await client.query("SHOW transaction_read_only");
  if(ro.rows[0]?.transaction_read_only!=="on")throw Error("READ_ONLY_NOT_CONFIRMED");
  const result=await client.query("SELECT u.id, u.firm_id, u.role, u.is_active, EXISTS (SELECT 1 FROM firms f WHERE f.id=u.firm_id) AS firm_exists FROM users u WHERE lower(btrim(u.email)) = $1 LIMIT 2",[address]);
  const owner=result.rows.length===1?result.rows[0]:null;
  const accountVerified=Boolean(owner&&String(owner.firm_id)===firm&&owner.is_active===true&&owner.firm_exists===true);
  const role=accountVerified?String(owner.role||"").trim().toLowerCase():null;
  const ready=accountVerified&&privileged.has(role);
  const counts=await client.query("SELECT lower(btrim(role)) AS role, count(*)::int AS n FROM users WHERE is_active IS DISTINCT FROM FALSE AND lower(btrim(role)) IN ('platform_admin','super_admin','platform_operator') GROUP BY 1");
  const inventory={platform_admin:0,super_admin:0,platform_operator:0};
  for(const row of counts.rows){if(!Object.hasOwn(inventory,row.role)||!Number.isSafeInteger(row.n)||row.n<0)throw Error("ROLE_INVENTORY_INVALID");inventory[row.role]=row.n;}
  report={...base,ok:true,status:ready?"owner_platform_role_verified":"owner_role_review_required",read_only_transaction_confirmed:true,owner_account_verified:accountVerified,current_role:role,platform_role_ready:ready,active_or_legacy_platform_accounts:inventory,other_account_roles_modified:false};
 }catch{report={...base,ok:false,status:"owner_preflight_stopped",code:"OWNER_PREFLIGHT_FAILED"};destroy=true;}
 finally{
  if(open)try{await client.query("ROLLBACK");}catch{destroy=true;report={...base,ok:false,status:"owner_preflight_stopped",code:"OWNER_ROLLBACK_FAILED"};}
  if(client)client.release(destroy);
 }
 return report;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 let pool;
 try{
  if(process.argv.length!==3||!["--preview","--audit"].includes(process.argv[2]))throw Error("INVALID_ARGUMENT");
  if(process.argv[2]==="--preview")console.log(JSON.stringify({...base,ok:true,status:"owner_preflight_plan_ready",database_connections:0},null,2));
  else {
   process.env.DOTENV_CONFIG_QUIET="true";
   pool=(await import(pathToFileURL(resolve(process.cwd(),"config/database.js")).href)).default;
   const result=await auditOwner(pool,process.env.SR12_OWNER_EMAIL,process.env.SR12_OWNER_FIRM_ID);
   console.log(JSON.stringify(result,null,2));if(!result.ok||!result.platform_role_ready)process.exitCode=1;
  }
 }catch{console.log(JSON.stringify({...base,ok:false,status:"owner_preflight_stopped",code:"OWNER_PREFLIGHT_FAILED"},null,2));process.exitCode=1;}
 finally{if(pool?.end)await pool.end();}
}
