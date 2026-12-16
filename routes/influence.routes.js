import {readFirmForecastEvidence} from '../services/firmForecastEvidence.service.js';
import {requireFirmContext} from '../middleware/authorization.middleware.js';
import {readFirmInfluence,firmInfluenceResponse} from '../services/firmInfluenceRead.service.js';
import express from "express";
import { requirePlatformOperator } from "../middleware/authorization.middleware.js";

import {
  influenceAlerts,
  influenceEntity,
  influenceHealth,
  influenceRankings,
  influenceState,
  influenceSummary,
  syncInfluence,
  influenceForecast,
  influenceForecastHealth,
  influenceMomentum,
  influenceOpportunities,
  influenceRisk,
  recalculateInfluence,
} from "../controllers/influence.controller.js";

const router = express.Router();
router.use(requireFirmContext);
// A separate read-only contract; the global forecast withholding below remains intact.
router.get('/forecast/evidence',async(req,res)=>{
 res.set('Cache-Control','no-store');
 try{return res.json(await readFirmForecastEvidence(req.user));}
 catch(error){return res.status(error.statusCode||503).json({ok:false,error:error.statusCode?error.message:'Forecast evidence is temporarily unavailable.'});}
});
// Client reads never touch mixed global snapshots or run schema/sync operations.
router.use(async(req,res,next)=>{
 if(req.method!=='GET')return next();
 res.set('Cache-Control','no-store');
 try{if(req.path==='/health'||req.path==='/forecast/health')return res.json({ok:true,scope:'firm_operational'});
  const allowed=['/summary','/rankings','/entity','/alerts','/forecast','/predictions','/opportunities','/risk','/momentum'];
  const state=/^\/state\/([A-Za-z]{2})$/.exec(req.path);if(!allowed.includes(req.path)&&!state)return res.status(404).json({ok:false,error:'Unknown influence read route'});
  const graph=await readFirmInfluence(req.user);return res.json(firmInfluenceResponse(graph,state?'/rankings':req.path,{...req.query,...(state?{state:state[1]}:{})}));
 }catch(e){return res.status(e.statusCode||503).json({ok:false,error:e.statusCode?e.message:'Firm influence evidence is temporarily unavailable.'});}
});


router.get("/health", influenceHealth);
router.get("/summary", influenceSummary);
router.get("/rankings", influenceRankings);
router.get("/state/:state", influenceState);
router.get("/entity", influenceEntity);
router.get("/alerts", influenceAlerts);
router.get("/forecast/health", influenceForecastHealth);
router.get("/forecast", influenceForecast);
router.get("/predictions", influenceForecast);
router.get("/opportunities", influenceOpportunities);
router.get("/risk", influenceRisk);
router.get("/momentum", influenceMomentum);

router.post("/recalculate", requirePlatformOperator, recalculateInfluence);

router.post("/sync", requirePlatformOperator, syncInfluence);

export default router;

