import express from "express";
import { requireAuth } from "../middleware/auth.middleware.js";
import { getPoliticalIntelligenceGraph } from "../services/politicalIntelligence.service.js";

const router = express.Router();

router.get("/graph", requireAuth, async (req, res) => {
  const cycle = req.query.cycle == null ? '' : String(req.query.cycle).trim();
  if (cycle && (!/^\d{4}$/.test(cycle) || Number(cycle)<1900 || Number(cycle)>2200 || Number(cycle)%2)) {
    return res.status(400).json({error:'Choose an even recorded election cycle from 1900 through 2200.'});
  }
  try {
    const data = await getPoliticalIntelligenceGraph({
      user: req.user || req.auth || {},
      query: req.query.q || "",
      state: req.query.state || "",
      type: req.query.type || "",
      cycle,
    });

    return res.json({ ok: true, ...data });
  } catch (error) {
    console.error("[political-intelligence] graph failed", error);
    return res.status(500).json({
      error: "Failed to load Political Intelligence Graph.",
      detail: error.message,
    });
  }
});

export default router;
