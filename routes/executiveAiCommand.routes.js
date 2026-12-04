import express from "express";
import {
  getExecutiveAiCommandController,
  seedExecutiveAiCommandController,
  generateExecutiveAiMissionController,
  getExecutiveAiCommandHealthController,
} from "../controllers/executiveAiCommand.controller.js";

import { requireAuth } from "../middleware/auth.middleware.js";
import { requireFirmContext, requireFirmAdministrator } from "../middleware/authorization.middleware.js";
const router = express.Router();
router.use(requireAuth, requireFirmContext);

router.get("/health", getExecutiveAiCommandHealthController);
router.get("/", getExecutiveAiCommandController);
router.post("/seed", requireFirmAdministrator, seedExecutiveAiCommandController);
router.post("/generate", requireFirmAdministrator, generateExecutiveAiMissionController);

export default router;
