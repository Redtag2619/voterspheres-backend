import express from "express";
import {
  getAutonomousCampaignOperationsController,
  seedAutonomousCampaignOperationsController,
  generateAutonomousOperationPlanController,
  getAutonomousCampaignOperationsHealthController,
} from "../controllers/autonomousCampaignOperations.controller.js";

import { requireAuth } from "../middleware/auth.middleware.js";
import { requireFirmContext, requireFirmAdministrator } from "../middleware/authorization.middleware.js";
const router = express.Router();
router.use(requireAuth, requireFirmContext);

router.get("/health", getAutonomousCampaignOperationsHealthController);
router.get("/", getAutonomousCampaignOperationsController);
router.post("/seed", requireFirmAdministrator, seedAutonomousCampaignOperationsController);
router.post("/generate", requireFirmAdministrator, generateAutonomousOperationPlanController);

export default router;
