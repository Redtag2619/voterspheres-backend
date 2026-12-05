import { getAutonomousCampaignOperations, getAutonomousCampaignOperationsHealth } from "../services/autonomousCampaignOperations.service.js";
import { assertOwnedWorkspace, currentFirmId } from "../middleware/authorization.middleware.js";

function parseWorkspace(value) {
  const text = String(value ?? "");
  return /^[1-9]\d*$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : null;
}
async function ownedWorkspace(req, res) {
  const firm = currentFirmId(req);
  if (!firm) { res.status(403).json({ ok: false, error: "Firm access required" }); return null; }
  const queryId = req.query?.workspace_id;
  const bodyId = req.body?.workspace_id;
  if (queryId != null && bodyId != null && String(queryId) !== String(bodyId)) {
    res.status(400).json({ ok: false, error: "Conflicting workspace IDs" }); return null;
  }
  const id = parseWorkspace(queryId ?? bodyId);
  if (!id) { res.status(400).json({ ok: false, error: "Explicit workspace_id required" }); return null; }
  if (!(await assertOwnedWorkspace(id, firm))) {
    res.status(404).json({ ok: false, error: "Workspace unavailable" }); return null;
  }
  return id;
}
async function read(req, res, health) {
  try {
    const id = await ownedWorkspace(req, res);
    if (!id) return;
    const data = health ? await getAutonomousCampaignOperationsHealth(id) : await getAutonomousCampaignOperations(id);
    return res.json({ ...data, ok: true, workspace_id: id });
  } catch {
    return res.status(503).json({ ok: false, error: "Autonomous operations data unavailable. No sample results substituted." });
  }
}
export function getAutonomousCampaignOperationsController(req, res) { return read(req, res, false); }
export function getAutonomousCampaignOperationsHealthController(req, res) { return read(req, res, true); }
async function unavailableMutation(req, res) {
  try {
    if (!(await ownedWorkspace(req, res))) return;
    return res.status(409).json({ ok: false, error: "Sample seeding and template generation are disabled. No records changed." });
  } catch { return res.status(503).json({ ok: false, error: "Workspace validation unavailable" }); }
}
export const seedAutonomousCampaignOperationsController = unavailableMutation;
export const generateAutonomousOperationPlanController = unavailableMutation;
