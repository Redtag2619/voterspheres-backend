import { requireEntitlement } from "../middleware/subscriptionEntitlement.middleware.js";
import { createSignalDirectoryHandler } from "../services/politicalSignalDirectoryRoute.mjs";
import { pool } from "../db/pool.js";
import express from "express";
import { requireAuth } from "../middleware/auth.middleware.js";
import { requireFirmAdministrator } from "../middleware/authorization.middleware.js";
import { getNarrativeDashboard, importNewsNarrativeSignals } from "../services/newsNarrativeIngestion.service.js";
import { positiveFirmId, ingestionHttpStatus, safeRouteCode } from "../services/politicalSignalIntegrity.mjs";

const router=express.Router();
function errorResponse(res,e,message){
 const status=[400,403,503].includes(e?.statusCode)?e.statusCode:500;
 return res.status(status).json({ok:false,error:message,code:safeRouteCode(e)});
}
router.get("/directory", requireAuth, requireEntitlement("narrative_intelligence"), createSignalDirectoryHandler(pool, "news"));

router.get("/dashboard",requireAuth,async(req,res)=>{
 try {
   const firmId=positiveFirmId(req.user?.firm_id);
   return res.json({ok:true,...await getNarrativeDashboard({firmId})});
 }catch(e){return errorResponse(res,e,"Failed to load news narrative dashboard.");}
});
router.post("/ingest",requireAuth,requireFirmAdministrator,async(req,res)=>{
 try {
   const firmId=positiveFirmId(req.user?.firm_id);
   const result=await importNewsNarrativeSignals({firmId,feeds:req.body?.feeds,limitPerFeed:req.body?.limit});
   return res.status(ingestionHttpStatus(result)).json(result);
 }catch(e){return errorResponse(res,e,"Failed to ingest news narrative signals.");}
});
export default router;
