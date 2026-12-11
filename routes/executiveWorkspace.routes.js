import { getCampaignOverview } from "../services/campaignOverview.service.js";
import express from "express";
import { requireAuth } from "../middleware/auth.middleware.js";
import {
  getExecutiveWorkspaceDashboard,
  getExecutiveWorkspaces,
} from "../services/executiveWorkspace.service.js";

const router = express.Router();

router.get("/workspaces", requireAuth, async (req, res) => {
  try {
    const data = await getExecutiveWorkspaces({
      user: req.user || req.auth || {},
    });

    return res.json({ ok: true, ...data });
  } catch (error) {
    console.error("[executive-workspace] workspaces failed", error);
    return res.status(500).json({
      error: "Failed to load executive workspaces.",
      detail: error.message,
    });
  }
});

router.get("/dashboard", requireAuth, async (req, res) => {
  try {
    const data = await getExecutiveWorkspaceDashboard({
      user: req.user || req.auth || {},
      workspaceId: req.query.workspace_id || null,
    });

    return res.json({ ok: true, ...data });
  } catch (error) {
    console.error("[executive-workspace] dashboard failed", error);
    return res.status(500).json({
      error: "Failed to load Executive Workspace.",
      detail: error.message,
    });
  }
});

router.get("/campaign-overview", requireAuth, async (req, res) => {
  try {
    const data = await getCampaignOverview({ user: req.user || req.auth || {}, workspaceId: req.query.workspace_id });
    res.set("Cache-Control", "private, no-store");
    return res.json({ ok: true, ...data });
  } catch (error) {
    const status = [400,403,404].includes(error.statusCode) ? error.statusCode : 500;
    return res.status(status).json({ error: status === 500 ? "Unable to load campaign overview. Please retry." : error.message });
  }
});

export default router;
