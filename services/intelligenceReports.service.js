import { pool } from "../db/pool.js";
import { getExecutiveMissionControl } from "./executiveMissionControl.service.js";
import { validateReportRequest, buildTypedIntelligenceReport } from "./intelligenceReportTemplates.js";
import { assertOwnedWorkspace, positiveId } from "../middleware/authorization.middleware.js"; 

function getFirmId(user = {}) {
  return user.firmId || user.firm_id || user.firm?.id || null;
}

function getUserId(user = {}) {
  return user.id || user.user_id || user.sub || null;
}

export async function ensureIntelligenceReportsTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS intelligence_reports (
      id SERIAL PRIMARY KEY,
      firm_id INTEGER NOT NULL,
      workspace_id INTEGER NULL,
      title TEXT NOT NULL,
      report_type TEXT DEFAULT 'daily_brief',
      state TEXT NULL,
      status TEXT DEFAULT 'generated',
      executive_summary TEXT NULL,
      report_body TEXT NOT NULL,
      sections JSONB DEFAULT '{}'::jsonb,
      source_snapshot JSONB DEFAULT '{}'::jsonb,
      created_by INTEGER NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_intelligence_reports_firm
    ON intelligence_reports (firm_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_intelligence_reports_workspace
    ON intelligence_reports (firm_id, workspace_id, created_at DESC);
  `);
}

export async function generateIntelligenceReport({ user = {}, payload = {} }) {
  const firmId = getFirmId(user);
  const userId = getUserId(user);
  if (!firmId) throw Object.assign(new Error("Missing firm context."), {statusCode:403});
  const request = validateReportRequest(payload);
  const workspaceId = request.workspace_id ? positiveId(request.workspace_id) : null;
  if (workspaceId && !(await assertOwnedWorkspace(workspaceId, firmId))) {
    throw Object.assign(new Error("Workspace not found."), {statusCode:404});
  }
  await ensureIntelligenceReportsTable();
  // One tenant-scoped snapshot per report. The type-specific builder selects and
  // scopes returned records; upstream firmwide summaries are never relabeled.
  const mission = await getExecutiveMissionControl({ user });
  const generated = buildTypedIntelligenceReport({request, mission, firmId});
  const result = await pool.query(`
    INSERT INTO intelligence_reports (
      firm_id, workspace_id, title, report_type, state, status,
      executive_summary, report_body, sections, source_snapshot,
      created_by, created_at, updated_at
    )
    VALUES ($1,$2,$3,$4,$5,'generated',$6,$7,$8::jsonb,$9::jsonb,$10,NOW(),NOW())
    RETURNING *
  `, [firmId, workspaceId, request.title, request.report_type, request.state,
      generated.executiveSummary, generated.reportBody,
      JSON.stringify(generated.sections), JSON.stringify(generated.sourceSnapshot), userId]);
  return result.rows[0];
}

export async function listIntelligenceReports({ user = {}, limit = 50, workspaceId = null }) {
  const firmId = getFirmId(user);
  if (!firmId) throw Object.assign(new Error("Missing firm context."), {statusCode:403});
  let scope = null;
  if (workspaceId !== null && workspaceId !== undefined && workspaceId !== "") {
    if (!/^[1-9]\d*$/.test(String(workspaceId)) || !Number.isSafeInteger(Number(workspaceId))) {
      throw Object.assign(new Error("Invalid campaign workspace."), {statusCode:400});
    }
    scope = Number(workspaceId);
    if (!(await assertOwnedWorkspace(scope,firmId))) throw Object.assign(new Error("Workspace not found."), {statusCode:404});
  }
  await ensureIntelligenceReportsTable();
  const boundedLimit = Math.max(1,Math.min(100,Math.trunc(Number(limit)) || 50));
  const result = await pool.query(`
    SELECT id, firm_id, workspace_id, title, report_type, state, status,
           executive_summary, created_at, updated_at
    FROM intelligence_reports
    WHERE firm_id = $1 AND ($3::integer IS NULL OR workspace_id = $3)
    ORDER BY created_at DESC, id DESC LIMIT $2
  `,[firmId,boundedLimit,scope]);
  return result.rows;
}

export async function getIntelligenceReport({ user = {}, id }) {
  await ensureIntelligenceReportsTable();

  const firmId = getFirmId(user);
  if (!firmId) throw new Error("Missing firm context.");

  const result = await pool.query(
    `
      SELECT *
      FROM intelligence_reports
      WHERE id = $1 AND firm_id = $2
      LIMIT 1
    `,
    [id, firmId]
  );

  if (!result.rows[0]) throw new Error("Report not found.");
  return result.rows[0];
}

export async function deleteIntelligenceReport({ user = {}, id }) {
  const firmId = getFirmId(user);
  if (!firmId) throw new Error("Missing firm context.");

  await pool.query(
    `
      DELETE FROM intelligence_reports
      WHERE id = $1 AND firm_id = $2
    `,
    [id, firmId]
  );

  return { ok: true };
}
