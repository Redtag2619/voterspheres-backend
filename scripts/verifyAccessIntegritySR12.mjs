import { pathToFileURL } from "node:url";
const base={phase:"SR.1.2",build:"SR12-ACCESS-INTEGRITY-1",database_writes:0,provider_requests:0,deployments:0,authorization_to_deploy:false};
const present=(env,names)=>names.every(k=>typeof env[k]==="string"&&env[k].trim()!=="");
export async function auditSchema(pool,env=process.env){
 let client,open=false,destroy=false;
 try {
  if(typeof pool?.connect!=="function")throw Error("TRANSACTION_POOL_REQUIRED");
  client=await pool.connect();
  await client.query("BEGIN READ ONLY");open=true;
  await client.query("SET LOCAL statement_timeout = '5s'");
  const state=await client.query("SHOW transaction_read_only");
  if(state.rows[0]?.transaction_read_only!=="on")throw Error("READ_ONLY_NOT_CONFIRMED");
  const r=await client.query(`SELECT table_name,column_name,data_type
    FROM information_schema.columns
    WHERE table_schema=current_schema()
    AND table_name IN ('users','firms','password_reset_tokens')
    AND column_name IN ('id','is_active','password_hash','firm_id','plan_tier','status','subscription_status','reset_token','user_id','used_at','expires_at')`);
  const fields=new Map(r.rows.map(x=>[x.table_name+"."+x.column_name,x.data_type]));
  const required=["users.id","users.is_active","users.password_hash","users.firm_id","firms.id","firms.plan_tier","firms.status","firms.subscription_status"];
  const missing=required.filter(k=>!fields.has(k));
  if(fields.has("users.is_active")&&fields.get("users.is_active")!=="boolean")missing.push("users.is_active:boolean");
  const resetExists=[...fields.keys()].some(k=>k.startsWith("password_reset_tokens."));
  if(resetExists)for(const k of ["id","reset_token","user_id","used_at","expires_at"])if(!fields.has("password_reset_tokens."+k))missing.push("password_reset_tokens."+k);
  const resetType=fields.get("password_reset_tokens.reset_token");
  if(resetExists&&resetType!=="text")missing.push("password_reset_tokens.reset_token:text");
  await client.query("ROLLBACK");open=false;
  const jwtConfigured=present(env,["JWT_SECRET"]),smtpConfigured=present(env,["SMTP_HOST","SMTP_USER","SMTP_PASS"]);
  const ok=missing.length===0&&jwtConfigured;
  return {...base,ok,status:ok?"access_schema_verified_read_only":"access_preflight_blocked",read_only_transaction_confirmed:true,database_connections:1,
    missing_or_incompatible_schema:missing,reset_table_present:resetExists,jwt_secret_configured:jwtConfigured,smtp_settings_present:smtpConfigured,
    stripe_settings_present:present(env,["STRIPE_SECRET_KEY","STRIPE_WEBHOOK_SECRET"]),smtp_delivery_verified:false,stripe_delivery_verified:false};
 }catch(e){
  return {...base,ok:false,status:"access_preflight_stopped",code:["TRANSACTION_POOL_REQUIRED","READ_ONLY_NOT_CONFIRMED"].includes(e.message)?e.message:"SR12_PREFLIGHT_FAILED"};
 }finally{
  if(open)try{await client.query("ROLLBACK");}catch{destroy=true;}
  if(client)client.release(destroy);
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 let pool;
 try{
  const args=process.argv.slice(2);
  if(args.length!==1||!["--preview","--audit"].includes(args[0]))throw Error("SR12_INVALID_ARGUMENT");
  if(args[0]==="--preview"){console.log(JSON.stringify({...base,ok:true,status:"access_preflight_plan_ready",database_connections:0},null,2));}
  else{
   process.env.DOTENV_CONFIG_QUIET="true";
   const mod=await import("../config/database.js");
   pool=mod.default;
   const result=await auditSchema(pool);
   console.log(JSON.stringify(result,null,2));if(!result.ok)process.exitCode=1;
  }
 }catch(e){console.log(JSON.stringify({...base,ok:false,status:"access_preflight_stopped",code:e.message==="SR12_INVALID_ARGUMENT"?e.message:"SR12_PREFLIGHT_FAILED"},null,2));process.exitCode=1;}
 finally{if(typeof pool?.end==="function")await pool.end();}
}
