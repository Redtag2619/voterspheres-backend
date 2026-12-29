import { requireEntitlement } from "../middleware/subscriptionEntitlement.middleware.js";
import { createSignalDirectoryHandler } from "../services/politicalSignalDirectoryRoute.mjs";
import { createReliabilityDashboardHandler } from "../services/politicalSignalReliabilityDashboard.mjs";
import express from "express";

import { pool } from "../db/pool.js";

import { requireAuth } from "../middleware/auth.middleware.js";
import { requireFirmAdministrator } from "../middleware/authorization.middleware.js";
import { manualMetadata, manualSignalType, safeArticleUrl, integrityError, ingestionHttpStatus } from "../services/politicalSignalIntegrity.mjs";

import { emitRealtimeEvent } from "../services/realtime.service.js";

import { importPoliticalSignalsFromFec } from "../services/politicalSignalIngestion.service.js";



const router = express.Router();



const INACTIVE_WORKSPACE_STATUSES = new Set([

  "archived",

  "inactive",

  "disabled",

]);



function getFirmId(req) {
  return req.user?.firm_id ?? null;
}

function text(value = "") {

  return String(value ?? "").trim();

}



function normalizeWorkspaceId(value) {

  if (value === undefined || value === null || value === "") {

    return null;

  }



  const workspaceId = Number(value);



  if (!Number.isInteger(workspaceId) || workspaceId <= 0) {

    const error = new Error("Invalid workspace id.");

    error.statusCode = 400;

    error.code = "INVALID_WORKSPACE_ID";

    throw error;

  }



  return workspaceId;

}



async function validateWorkspaceAccess({

  workspaceId,

  firmId,

  requireActive = false,

}) {

  if (!workspaceId) return null;



  const result = await pool.query(

    `

      SELECT

        id,

        firm_id,

        name,

        status,

        state,

        office,

        cycle

      FROM workspaces

      WHERE id = $1

        AND firm_id = $2

      LIMIT 1

    `,

    [workspaceId, firmId]

  );



  const workspace = result.rows?.[0] || null;



  if (!workspace) {

    const error = new Error(

      "Workspace is not available for this firm."

    );

    error.statusCode = 403;

    error.code = "WORKSPACE_NOT_AVAILABLE";

    throw error;

  }



  if (requireActive) {

    const status = text(

      workspace.status || "active"

    ).toLowerCase();



    if (INACTIVE_WORKSPACE_STATUSES.has(status)) {

      const error = new Error(

        "Workspace is archived, inactive, or disabled."

      );

      error.statusCode = 409;

      error.code = "WORKSPACE_INACTIVE";

      throw error;

    }

  }



  return workspace;

}



function scoreSignal(signal = {}) {

  const severity = text(signal.severity).toLowerCase();

  const type = text(signal.signal_type).toLowerCase();



  let score = 20;



  if (severity === "critical") score += 55;

  else if (severity === "high") score += 40;

  else if (severity === "medium") score += 25;

  else score += 10;



  if (

    [

      "polling",

      "fundraising",

      "news",

      "turnout",

      "mailops",

      "vendor",

    ].includes(type)

  ) {

    score += 10;

  }



  if (signal.state) score += 5;

  if (signal.county) score += 5;



  return Math.min(

    100,

    Math.max(0, Math.round(score))

  );

}



function riskFromScore(score = 0) {

  if (score >= 82) return "Critical";

  if (score >= 65) return "High";

  if (score >= 42) return "Elevated";

  return "Stable";

}



function sendRouteError(res, error, fallbackMessage) {

  const statusCode = Number(error?.statusCode) || 500;



  return res.status(statusCode).json({

    ok: false,

    error:

      statusCode >= 500

        ? fallbackMessage

        : error?.message || fallbackMessage,

    code: statusCode < 500 || /^NI12_[A-Z_]+$/.test(error?.code || "") ? error?.code : undefined,

    detail:

      statusCode >= 500 || process.env.NODE_ENV === "production"

        ? undefined

        : error?.message,

  });

}



router.get("/directory", requireAuth, requireEntitlement("political_signals"), createSignalDirectoryHandler(pool, "all"));

router.get("/reliability", requireAuth, requireFirmAdministrator, requireEntitlement("political_signals"), requireEntitlement("narrative_intelligence"), createReliabilityDashboardHandler(pool));

router.get("/dashboard", requireAuth, async (req, res) => {

  try {





    const firmId = Number(getFirmId(req));



    if (!Number.isInteger(firmId) || firmId <= 0) {

      return res.status(401).json({

        error: "Missing firm context",

      });

    }



    const result = await pool.query(

      `

        SELECT *, COUNT(*) OVER()::int AS ni12_total_available

        FROM public.political_signals

        WHERE firm_id = $1

        ORDER BY observed_at DESC, created_at DESC, id DESC

        LIMIT 250

      `,

      [firmId]

    );



    const raw = result.rows || [];
    const totalAvailable = raw[0]?.ni12_total_available ?? 0;
    const rows = raw.map(({ ni12_total_available, ...row }) => ({ ...row, url: safeArticleUrl(row.url) }));



    const avg = rows.length

      ? Math.round(

          rows.reduce(

            (sum, item) =>

              sum + Number(item.signal_score || 0),

            0

          ) / rows.length

        )

      : 0;



    const byType = rows.reduce((acc, item) => {

      const key = item.signal_type || "general";

      acc[key] = (acc[key] || 0) + 1;

      return acc;

    }, Object.create(null));



    const byState = rows.reduce((acc, item) => {

      const key = item.state || "National";

      acc[key] = (acc[key] || 0) + 1;

      return acc;

    }, Object.create(null));



    return res.json({

      ok: true,

      summary: {

        total_signals: rows.length,
        total_available: totalAvailable,
        window_limit: 250,

        critical: rows.filter(

          (x) => x.risk === "Critical"

        ).length,

        high: rows.filter(

          (x) => x.risk === "High"

        ).length,

        elevated: rows.filter(

          (x) => x.risk === "Elevated"

        ).length,

        average_signal_score: avg,

        national_risk: rows.length ? riskFromScore(avg) : "Unknown",

        by_type: byType,

        by_state: byState,

      },

      signals: rows,

      updated_at: new Date().toISOString(),

    });

  } catch (error) {

    return sendRouteError(

      res,

      error,

      "Failed to load live political signals."

    );

  }

});



router.get("/workspace/:id", requireAuth, async (req, res) => {

  try {





    const firmId = Number(getFirmId(req));



    if (!Number.isInteger(firmId) || firmId <= 0) {

      return res.status(401).json({

        error: "Missing firm context",

      });

    }



    const workspaceId = normalizeWorkspaceId(

      req.params.id

    );



    const workspace = await validateWorkspaceAccess({

      workspaceId,

      firmId,

      requireActive: false,

    });



    const result = await pool.query(

      `

        SELECT *

        FROM public.political_signals

        WHERE firm_id = $1

          AND workspace_id = $2

        ORDER BY observed_at DESC, created_at DESC, id DESC

        LIMIT 150

      `,

      [firmId, workspaceId]

    );



    return res.json({

      ok: true,

      workspace,

      signals: result.rows || [],

    });

  } catch (error) {

    return sendRouteError(

      res,

      error,

      "Failed to load workspace signals."

    );

  }

});



router.get("/state/:state", requireAuth, async (req, res) => {

  try {





    const firmId = Number(getFirmId(req));



    if (!Number.isInteger(firmId) || firmId <= 0) {

      return res.status(401).json({

        error: "Missing firm context",

      });

    }



    const state = text(req.params.state).toUpperCase();



    const result = await pool.query(

      `

        SELECT *

        FROM public.political_signals

        WHERE firm_id = $1

          AND UPPER(COALESCE(state, '')) = $2

        ORDER BY observed_at DESC, created_at DESC, id DESC

        LIMIT 150

      `,

      [firmId, state]

    );



    return res.json({

      ok: true,

      state,

      signals: result.rows || [],

    });

  } catch (error) {

    return sendRouteError(

      res,

      error,

      "Failed to load state signals."

    );

  }

});



router.post("/", requireAuth, async (req, res) => {

  try {





    const firmId = Number(getFirmId(req));



    if (!Number.isInteger(firmId) || firmId <= 0) {

      return res.status(401).json({

        error: "Missing firm context",

      });

    }



    const title = text(req.body?.title);
    const requestedUrl = text(req.body?.url);
    if (requestedUrl && !safeArticleUrl(requestedUrl)) {
      throw integrityError("NI12_INVALID_ARTICLE_URL");
    }
    const metadata = manualMetadata(req.body?.metadata);
    const signalType = manualSignalType(req.body?.signal_type);



    if (!title) {

      return res.status(400).json({

        error: "Signal title is required",

      });

    }



    const workspaceId = normalizeWorkspaceId(

      req.body.workspace_id

    );



    const workspace = await validateWorkspaceAccess({

      workspaceId,

      firmId,

      requireActive: true,

    });



    const payload = {

      firm_id: firmId,

      workspace_id: workspaceId,

      signal_type:

        signalType,

      source: text(req.body.source) || "Manual",

      title,

      summary: text(req.body.summary),

      state:

        text(req.body.state).toUpperCase() ||

        text(workspace?.state).toUpperCase() ||

        null,

      county: text(req.body.county) || null,

      severity: text(req.body.severity) || "medium",

      url: requestedUrl || null,

      metadata,
    };



    const signalScore = scoreSignal(payload);

    const risk = riskFromScore(signalScore);



    const created = await pool.query(

      `

        INSERT INTO public.political_signals (

          firm_id,

          workspace_id,

          signal_type,

          source,

          title,

          summary,

          state,

          county,

          severity,

          signal_score,

          risk,

          url,

          metadata,

          observed_at,

          created_at,

          updated_at

        )

        VALUES (

          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,

          $13::jsonb,NOW(),NOW(),NOW()

        )

        RETURNING *

      `,

      [

        payload.firm_id,

        payload.workspace_id,

        payload.signal_type,

        payload.source,

        payload.title,

        payload.summary,

        payload.state,

        payload.county,

        payload.severity,

        signalScore,

        risk,

        payload.url,

        JSON.stringify(payload.metadata),

      ]

    );



    const signal = created.rows[0];



    emitRealtimeEvent({

      type: "political.signal.created",

      channel: "political-signals",

      workspace_id: signal.workspace_id,

      firm_id: signal.firm_id,

      state: signal.state,

      payload: {

        signal,

      },

    });



    return res.status(201).json({

      ok: true,

      signal,

    });

  } catch (error) {

    return sendRouteError(

      res,

      error,

      "Failed to create political signal."

    );

  }

});



router.post("/ingest/fec", requireAuth, requireFirmAdministrator, async (req, res) => {

  try {

    const firmId = Number(getFirmId(req));



    if (!Number.isInteger(firmId) || firmId <= 0) {

      return res.status(401).json({

        error: "Missing firm context",

      });

    }



    const result = await importPoliticalSignalsFromFec({

      firmId,

      limit: req.body?.limit,

    });



    return res.status(ingestionHttpStatus(result)).json(result);

  } catch (error) {

    return sendRouteError(

      res,

      error,

      "Failed to import FEC political signals."

    );

  }

});



export default router;

