import { readSignalDirectory } from "./politicalSignalDirectory.mjs";
const administer=new Set(["platform_admin","super_admin","firm_admin","admin"]);
const entitled=(resolution,key)=>Boolean(resolution?.platformAdmin===true||Array.isArray(resolution?.entitlements)&&resolution.entitlements.includes(key));
export function directoryCapabilities(req){
 const entitlements=req.entitlements;
 return {
 all_signals:entitled(entitlements,"political_signals"),
 news_narratives:entitled(entitlements,"narrative_intelligence"),
 narrative_workflows:entitled(entitlements,"narrative_response"),
 manual_signal:entitled(entitlements,"political_signals"),
 import_news:entitled(entitlements,"narrative_intelligence")&&administer.has(String(req.user?.role||"").trim().toLowerCase())
 };
}
export function createSignalDirectoryHandler(db,scope){
 if(!["all","news"].includes(scope))throw new Error("NI13_SCOPE_INVALID");
 return async(req,res)=>{
  res.set("Cache-Control","no-store");
  const capability=directoryCapabilities(req);
  if(!(scope==="news"?capability.news_narratives:capability.all_signals))return res.status(403).json({ok:false,code:"NI13_ACCESS_REQUIRED",error:"Access to this intelligence view is not available."});
  try{
   const result=await readSignalDirectory(db,{scope,firmId:req.user?.firm_id,query:req.query});
   return res.json({...result,capabilities:capability});
  }catch(error){
   const status=error?.statusCode===400?400:error?.statusCode===403?403:503;
   const code=/^(?:NI13_[A-Z_]+|NI12_EXPLICIT_FIRM_REQUIRED)$/.test(error?.code||"")?error.code:"NI13_DIRECTORY_UNAVAILABLE";
   return res.status(status).json({ok:false,code,error:status===400?"Invalid directory filters.":status===403?"Firm access required.":"Signal directory temporarily unavailable."});
  }
 };
}
