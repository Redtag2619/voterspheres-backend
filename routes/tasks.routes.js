import express from "express";
import { pool } from "../db/pool.js";
import { publishEvent } from "../lib/intelligence.events.js"; 

const router = express.Router();

function text(value = "") {
  return String(value ?? "").trim();
}

function firmIdFromRequest(req) {
  const firmId = Number(req.user?.firm_id);
  if (!Number.isInteger(firmId) || firmId <= 0) return null;
  return firmId;
}

async function validateWorkspace(workspaceId, firmId) {
  if (workspaceId === undefined || workspaceId === null || workspaceId === "") return null;
  const id = Number(workspaceId);
  if (!Number.isInteger(id) || id <= 0) throw Object.assign(new Error("Invalid workspace id"), { statusCode: 400 });
  const result = await pool.query(`SELECT id FROM workspaces WHERE id = $1 AND firm_id = $2 LIMIT 1`, [id, firmId]);
  if (!result.rows[0]) throw Object.assign(new Error("Workspace not found"), { statusCode: 404 });
  return id;
}

function normalizeStatus(value = "open") {
  const status = text(value).toLowerCase();

  if (["complete", "completed", "done"].includes(status)) return "complete";
  if (["in_progress", "in progress", "started", "active"].includes(status)) return "in_progress";
  if (["blocked", "hold", "paused"].includes(status)) return "blocked";

  return "open";
}

function normalizePriority(value = "medium") {
  const priority = text(value).toLowerCase();

  if (["critical", "high"].includes(priority)) return priority;
  if (priority === "low") return "low";

  return "medium";
}

function normalizeMetadata(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value;
}

function initialsFromName(name = "Command Team") {
  return (
    text(name)
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join("") || "CT"
  );
}

function emitTaskEvent(type, payload = {}) {
  try {
    publishEvent({
      type,
      channel: "tasks",
      timestamp: new Date().toISOString(),
      payload
    });
  } catch (error) {
    console.warn(`Realtime task event failed: ${type}`, error?.message || error);
  }
}

function getDedupeKey(metadata = {}) {
  return (
    text(metadata.vendor_action_id) ||
    text(metadata.feed_id) ||
    text(metadata.signal_id) ||
    text(metadata.action_id) ||
    ""
  );
}

async function ensureTasksTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS tasks (
      id SERIAL PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT,
      source TEXT DEFAULT 'command_center',
      state TEXT DEFAULT 'National',
      office TEXT DEFAULT 'Statewide',
      priority TEXT DEFAULT 'medium',
      status TEXT DEFAULT 'open',
      assigned_to TEXT DEFAULT 'Command Team',
      assigned_to_user_id TEXT,
      assigned_to_email TEXT,
      assignee_avatar TEXT,
      assignee_initials TEXT,
      created_by TEXT,
      created_by_user_id TEXT,
      created_by_email TEXT,
      due_label TEXT DEFAULT 'Today',
      metadata JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);

  const columns = [
    ["title", "TEXT"],
    ["description", "TEXT"],
    ["source", "TEXT DEFAULT 'command_center'"],
    ["state", "TEXT DEFAULT 'National'"],
    ["office", "TEXT DEFAULT 'Statewide'"],
    ["priority", "TEXT DEFAULT 'medium'"],
    ["status", "TEXT DEFAULT 'open'"],
    ["assigned_to", "TEXT DEFAULT 'Command Team'"],
    ["assigned_to_user_id", "TEXT"],
    ["assigned_to_email", "TEXT"],
    ["assignee_avatar", "TEXT"],
    ["assignee_initials", "TEXT"],
    ["created_by", "TEXT"],
    ["created_by_user_id", "TEXT"],
    ["created_by_email", "TEXT"],
    ["due_label", "TEXT DEFAULT 'Today'"],
    ["firm_id", "INTEGER"],
    ["workspace_id", "INTEGER"],
    ["metadata", "JSONB DEFAULT '{}'::jsonb"],
    ["created_at", "TIMESTAMP DEFAULT NOW()"],
    ["updated_at", "TIMESTAMP DEFAULT NOW()"]
  ];

  for (const [name, type] of columns) {
    await pool.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS ${name} ${type}`);
  }

  await pool.query(`CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_tasks_source ON tasks(source)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_tasks_state ON tasks(state)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_tasks_assigned_to ON tasks(assigned_to)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_tasks_assigned_to_user_id ON tasks(assigned_to_user_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_tasks_firm_id ON tasks(firm_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_tasks_workspace_id ON tasks(workspace_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_tasks_metadata_feed_id ON tasks((metadata->>'feed_id'))`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_tasks_metadata_signal_id ON tasks((metadata->>'signal_id'))`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_tasks_metadata_vendor_action_id ON tasks((metadata->>'vendor_action_id'))`);
}

async function ensureTaskCollaborationTables() {
  await ensureTasksTable();

  await pool.query(`
    CREATE TABLE IF NOT EXISTS task_comments (
      id SERIAL PRIMARY KEY,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      author_name TEXT DEFAULT 'Command Team',
      author_user_id TEXT,
      author_email TEXT,
      author_initials TEXT,
      metadata JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS task_activity (
      id SERIAL PRIMARY KEY,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL DEFAULT 'task.updated',
      title TEXT NOT NULL,
      detail TEXT,
      actor_name TEXT DEFAULT 'System',
      actor_user_id TEXT,
      actor_email TEXT,
      actor_initials TEXT,
      metadata JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);

  const commentColumns = [
    ["body", "TEXT"],
    ["author_name", "TEXT DEFAULT 'Command Team'"],
    ["author_user_id", "TEXT"],
    ["author_email", "TEXT"],
    ["author_initials", "TEXT"],
    ["firm_id", "INTEGER"],
    ["workspace_id", "INTEGER"],
    ["metadata", "JSONB DEFAULT '{}'::jsonb"],
    ["created_at", "TIMESTAMP DEFAULT NOW()"],
    ["updated_at", "TIMESTAMP DEFAULT NOW()"]
  ];

  for (const [name, type] of commentColumns) {
    await pool.query(`ALTER TABLE task_comments ADD COLUMN IF NOT EXISTS ${name} ${type}`);
  }

  const activityColumns = [
    ["event_type", "TEXT NOT NULL DEFAULT 'task.updated'"],
    ["title", "TEXT NOT NULL DEFAULT 'Task updated'"],
    ["detail", "TEXT"],
    ["actor_name", "TEXT DEFAULT 'System'"],
    ["actor_user_id", "TEXT"],
    ["actor_email", "TEXT"],
    ["actor_initials", "TEXT"],
    ["firm_id", "INTEGER"],
    ["workspace_id", "INTEGER"],
    ["metadata", "JSONB DEFAULT '{}'::jsonb"],
    ["created_at", "TIMESTAMP DEFAULT NOW()"]
  ];

  for (const [name, type] of activityColumns) {
    await pool.query(`ALTER TABLE task_activity ADD COLUMN IF NOT EXISTS ${name} ${type}`);
  }

  await pool.query(`CREATE INDEX IF NOT EXISTS idx_task_comments_task_id ON task_comments(task_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_task_comments_created_at ON task_comments(created_at DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_task_activity_task_id ON task_activity(task_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_task_activity_created_at ON task_activity(created_at DESC)`);
}

async function findTaskById(id, firmId) {
  const result = await pool.query(`SELECT * FROM tasks WHERE id = $1 AND firm_id = $2`, [id, firmId]);
  return result.rows[0] || null;
}

async function addActivity(taskId, firmId, workspaceId, event = {}) {
  await ensureTaskCollaborationTables();

  const actorName = text(event.actor_name) || text(event.actor) || "System";

  const result = await pool.query(
    `
    INSERT INTO task_activity (
      task_id,
      event_type,
      title,
      detail,
      actor_name,
      actor_user_id,
      actor_email,
      actor_initials,
      firm_id,
      workspace_id,
      metadata,
      created_at
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,NOW())
    RETURNING *
    `,
    [
      taskId,
      text(event.event_type) || "task.updated",
      text(event.title) || "Task updated",
      text(event.detail),
      actorName,
      text(event.actor_user_id) || null,
      text(event.actor_email) || null,
      text(event.actor_initials) || initialsFromName(actorName),
      firmId,
      workspaceId || null,
      JSON.stringify(normalizeMetadata(event.metadata))
    ]
  );

  const activity = result.rows[0];

  emitTaskEvent("task.activity_created", {
    task_id: taskId,
    activity
  });

  return activity;
}

async function findDuplicateTask(metadata = {}, firmId) {
  const vendorActionId = text(metadata.vendor_action_id);
  const feedId = text(metadata.feed_id);
  const signalId = text(metadata.signal_id);
  const actionId = text(metadata.action_id);

  if (!vendorActionId && !feedId && !signalId && !actionId) return null;

  const result = await pool.query(
    `
    SELECT *
    FROM tasks
    WHERE firm_id = $5 AND (
      ($1 <> '' AND metadata->>'vendor_action_id' = $1)
      OR ($2 <> '' AND metadata->>'feed_id' = $2)
      OR ($3 <> '' AND metadata->>'signal_id' = $3)
      OR ($4 <> '' AND metadata->>'action_id' = $4)
    )
    ORDER BY created_at DESC
    LIMIT 1
    `,
    [vendorActionId, feedId, signalId, actionId, firmId]
  );

  return result.rows[0] || null;
}

function normalizeTaskPayload(body = {}, current = {}) {
  const assignedTo =
    text(body.assigned_to) ||
    text(body.assignee_name) ||
    text(current.assigned_to) ||
    "Command Team";

  return {
    title: text(body.title) || text(current.title) || "Untitled task",
    description:
      body.description === undefined ? current.description || "" : text(body.description),
    source: text(body.source) || text(current.source) || "command_center",
    state: text(body.state) || text(current.state) || "National",
    office: text(body.office) || text(current.office) || "Statewide",
    priority:
      body.priority === undefined
        ? normalizePriority(current.priority || "medium")
        : normalizePriority(body.priority),
    status:
      body.status === undefined
        ? normalizeStatus(current.status || "open")
        : normalizeStatus(body.status),
    assigned_to: assignedTo,
    assigned_to_user_id:
      body.assigned_to_user_id === undefined
        ? current.assigned_to_user_id || null
        : text(body.assigned_to_user_id) || null,
    assigned_to_email:
      body.assigned_to_email === undefined
        ? current.assigned_to_email || null
        : text(body.assigned_to_email) || null,
    assignee_avatar:
      body.assignee_avatar === undefined
        ? current.assignee_avatar || null
        : text(body.assignee_avatar) || null,
    assignee_initials:
      text(body.assignee_initials) ||
      text(current.assignee_initials) ||
      initialsFromName(assignedTo),
    created_by:
      body.created_by === undefined
        ? current.created_by || "System"
        : text(body.created_by) || "System",
    created_by_user_id:
      body.created_by_user_id === undefined
        ? current.created_by_user_id || null
        : text(body.created_by_user_id) || null,
    created_by_email:
      body.created_by_email === undefined
        ? current.created_by_email || null
        : text(body.created_by_email) || null,
    due_label: text(body.due_label) || text(current.due_label) || "Today"
  };
}

function taskActivityTitle(before = {}, after = {}) {
  const changes = [];

  if (normalizeStatus(before.status) !== normalizeStatus(after.status)) {
    changes.push(`status changed to ${normalizeStatus(after.status).replace("_", " ")}`);
  }

  if (text(before.assigned_to) !== text(after.assigned_to)) {
    changes.push(`reassigned to ${after.assigned_to || "Command Team"}`);
  }

  if (text(before.priority) !== text(after.priority)) {
    changes.push(`priority changed to ${after.priority || "medium"}`);
  }

  if (!changes.length) return "Task updated";

  return `Task ${changes.join(" and ")}`;
}

router.get("/", async (req, res) => {
  try {
    await ensureTaskCollaborationTables();

    const limit = Math.max(1, Math.min(250, Number(req.query.limit) || 100));
    const status = text(req.query.status).toLowerCase();
    const source = text(req.query.source).toLowerCase();
    const assignedTo = text(req.query.assigned_to).toLowerCase();
    const assignedToUserId = text(req.query.assigned_to_user_id);
    const firmId = firmIdFromRequest(req);
    if (!firmId) return res.status(403).json({ error: "Firm access required" });
    const workspaceId = text(req.query.workspace_id || req.query.campaign_id);
    const taskId = text(req.query.task_id);
    if (taskId && (!/^[1-9]\d*$/.test(taskId) || !Number.isSafeInteger(Number(taskId)))) {
      return res.status(400).json({error:"Invalid task id"});
    }

    const result = await pool.query(
      `
      SELECT *
      FROM public.operational_tasks
      WHERE ($1 = '' OR LOWER(COALESCE(status, '')) = $1)
        AND ($2 = '' OR LOWER(COALESCE(source, '')) = $2)
        AND ($3 = '' OR LOWER(COALESCE(assigned_to, '')) = $3)
        AND ($4 = '' OR COALESCE(assigned_to_user_id, '') = $4)
        AND ($6 = '' OR COALESCE(firm_id::text, '') = $6)
        AND ($7 = '' OR COALESCE(workspace_id::text, '') = $7)
        AND ($8 = '' OR id::text = $8)
      ORDER BY
        CASE LOWER(COALESCE(status, 'open'))
          WHEN 'open' THEN 0
          WHEN 'in_progress' THEN 1
          WHEN 'blocked' THEN 2
          WHEN 'complete' THEN 3
          ELSE 4
        END,
        updated_at DESC,
        created_at DESC
      LIMIT $5
      `,
      [status, source, assignedTo, assignedToUserId, limit, String(firmId || ""), String(workspaceId || ""), taskId]
    );

    res.json({
      ok: true,
      total: result.rows.length,
      results: result.rows
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Failed to load tasks" });
  }
});

router.get("/assignees", async (req, res) => {
  try {
    await ensureTaskCollaborationTables();

    const firmId = firmIdFromRequest(req);
    if (!firmId) return res.status(403).json({ error: "Firm access required" });
    const result = await pool.query(`
      SELECT
        COALESCE(NULLIF(assigned_to, ''), 'Command Team') AS name,
        COALESCE(NULLIF(assigned_to_user_id, ''), '') AS user_id,
        COALESCE(NULLIF(assigned_to_email, ''), '') AS email,
        COALESCE(NULLIF(assignee_avatar, ''), '') AS avatar,
        COALESCE(NULLIF(assignee_initials, ''), '') AS initials,
        COUNT(*)::int AS task_count,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) <> 'complete')::int AS open_count,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'complete')::int AS complete_count
      FROM public.operational_tasks
      WHERE firm_id = $1
      GROUP BY
        COALESCE(NULLIF(assigned_to, ''), 'Command Team'),
        COALESCE(NULLIF(assigned_to_user_id, ''), ''),
        COALESCE(NULLIF(assigned_to_email, ''), ''),
        COALESCE(NULLIF(assignee_avatar, ''), ''),
        COALESCE(NULLIF(assignee_initials, ''), '')
      ORDER BY open_count DESC, task_count DESC, name ASC
    `, [firmId]);

    res.json({
      ok: true,
      total: result.rows.length,
      results: result.rows.map((row) => ({
        ...row,
        initials: row.initials || initialsFromName(row.name)
      }))
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Failed to load assignees" });
  }
});

router.get("/feed-state", async (req, res) => {
  try {
    await ensureTaskCollaborationTables();

    const ids = String(req.query.ids || "")
      .split(",")
      .map((item) => text(item))
      .filter(Boolean)
      .slice(0, 100);

    if (!ids.length) {
      return res.json({ ok: true, results: {} });
    }
    const firmId = firmIdFromRequest(req);
    if (!firmId) return res.status(403).json({ error: "Firm access required" });

    const result = await pool.query(
      `
      SELECT
        id,
        title,
        status,
        source,
        assigned_to,
        assigned_to_user_id,
        assigned_to_email,
        assignee_avatar,
        assignee_initials,
        metadata,
        updated_at
      FROM public.operational_tasks
      WHERE firm_id = $2 AND (
        metadata->>'feed_id' = ANY($1::text[])
        OR metadata->>'signal_id' = ANY($1::text[])
      )
      ORDER BY updated_at DESC
      `,
      [ids, firmId]
    );

    const results = {};

    for (const task of result.rows) {
      const feedId = task.metadata?.feed_id || task.metadata?.signal_id;
      if (!feedId || results[feedId]) continue;

      results[feedId] = {
        exists: true,
        task_id: task.id,
        status: task.status || "open",
        source: task.source,
        title: task.title,
        assigned_to: task.assigned_to || "Command Team",
        assigned_to_user_id: task.assigned_to_user_id,
        assigned_to_email: task.assigned_to_email,
        assignee_avatar: task.assignee_avatar,
        assignee_initials: task.assignee_initials || initialsFromName(task.assigned_to),
        updated_at: task.updated_at
      };
    }

    res.json({ ok: true, results });
  } catch (err) {
    res.status(500).json({ error: err.message || "Failed to load feed task state" });
  }
});

router.get("/:id/comments", async (req, res) => {
  try {
    await ensureTaskCollaborationTables();

    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid task id" });

    const firmId = firmIdFromRequest(req);
    if (!firmId) return res.status(403).json({ error: "Firm access required" });
    const task = await findTaskById(id, firmId);
    if (!task) return res.status(404).json({ error: "Task not found" });

    const result = await pool.query(
      `
      SELECT *
      FROM task_comments
      WHERE task_id = $1 AND firm_id = $2
      ORDER BY created_at DESC
      `,
      [id, firmId]
    );

    res.json({ ok: true, total: result.rows.length, results: result.rows });
  } catch (err) {
    res.status(500).json({ error: err.message || "Failed to load task comments" });
  }
});

router.post("/:id/comments", async (req, res) => {
  try {
    await ensureTaskCollaborationTables();

    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid task id" });

    const firmId = firmIdFromRequest(req);
    if (!firmId) return res.status(403).json({ error: "Firm access required" });
    const task = await findTaskById(id, firmId);
    if (!task) return res.status(404).json({ error: "Task not found" });

    const body = text(req.body.body || req.body.text || req.body.comment);
    if (!body) return res.status(400).json({ error: "Comment body is required" });

    const authorName = text(`${req.user?.first_name || ""} ${req.user?.last_name || ""}`) || text(req.user?.email) || "Command Team";

    const commentResult = await pool.query(
      `
      INSERT INTO task_comments (
        task_id,
        body,
        author_name,
        author_user_id,
        author_email,
        author_initials,
        firm_id,
        workspace_id,
        metadata,
        created_at,
        updated_at
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,NOW(),NOW())
      RETURNING *
      `,
      [
        id,
        body,
        authorName,
        String(req.user?.id || "") || null,
        text(req.user?.email) || null,
        initialsFromName(authorName),
        firmId,
        task.workspace_id || null,
        JSON.stringify(normalizeMetadata(req.body.metadata))
      ]
    );

    const comment = commentResult.rows[0];

    const activity = await addActivity(id, firmId, task.workspace_id, {
      event_type: "task.comment.created",
      title: `Comment added by ${comment.author_name}`,
      detail: comment.body,
      actor_name: comment.author_name,
      actor_user_id: comment.author_user_id,
      actor_email: comment.author_email,
      actor_initials: comment.author_initials,
      metadata: { comment_id: comment.id }
    });

    emitTaskEvent("task.comment_created", {
      task_id: id,
      comment,
      activity
    });

    res.status(201).json({ ok: true, comment, activity });
  } catch (err) {
    res.status(500).json({ error: err.message || "Failed to create task comment" });
  }
});

router.get("/:id/activity", async (req, res) => {
  try {
    await ensureTaskCollaborationTables();

    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid task id" });

    const firmId = firmIdFromRequest(req);
    if (!firmId) return res.status(403).json({ error: "Firm access required" });
    const task = await findTaskById(id, firmId);
    if (!task) return res.status(404).json({ error: "Task not found" });

    const result = await pool.query(
      `
      SELECT *
      FROM task_activity
      WHERE task_id = $1 AND firm_id = $2
      ORDER BY created_at DESC
      `,
      [id, firmId]
    );

    res.json({ ok: true, total: result.rows.length, results: result.rows });
  } catch (err) {
    res.status(500).json({ error: err.message || "Failed to load task activity" });
  }
});

router.get("/:id/timeline", async (req, res) => {
  try {
    await ensureTaskCollaborationTables();

    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "Invalid task id" });

    const firmId = firmIdFromRequest(req);
    if (!firmId) return res.status(403).json({ error: "Firm access required" });
    const task = await findTaskById(id, firmId);
    if (!task) return res.status(404).json({ error: "Task not found" });

    const [comments, activity] = await Promise.all([
      pool.query(`SELECT * FROM task_comments WHERE task_id = $1 AND firm_id = $2 ORDER BY created_at DESC`, [id, firmId]),
      pool.query(`SELECT * FROM task_activity WHERE task_id = $1 AND firm_id = $2 ORDER BY created_at DESC`, [id, firmId])
    ]);

    res.json({
      ok: true,
      task,
      comments: comments.rows,
      activity: activity.rows
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Failed to load task timeline" });
  }
});

router.post("/", async (req, res) => {
  try {
    await ensureTaskCollaborationTables();

    const firmId = firmIdFromRequest(req);
    if (!firmId) return res.status(403).json({ error: "Firm access required" });
    const workspaceId = await validateWorkspace(
      req.body.workspace_id || req.body.campaign_id || req.query.workspace_id,
      firmId
    );

    const metadata = normalizeMetadata(req.body.metadata);
    const duplicate = await findDuplicateTask(metadata, firmId);

    if (duplicate) {
      return res.status(200).json({
        ok: true,
        duplicate: true,
        task: duplicate,
        dedupe_key: getDedupeKey(metadata)
      });
    }

    const payload = normalizeTaskPayload(req.body);
    const result = await pool.query(
      `
      INSERT INTO tasks (
        title,
        description,
        source,
        state,
        office,
        priority,
        status,
        assigned_to,
        assigned_to_user_id,
        assigned_to_email,
        assignee_avatar,
        assignee_initials,
        created_by,
        created_by_user_id,
        created_by_email,
        due_label,
        firm_id,
        workspace_id,
        metadata,
        created_at,
        updated_at
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,NOW(),NOW())
      RETURNING *
      `,
      [
        payload.title,
        payload.description,
        payload.source,
        payload.state,
        payload.office,
        payload.priority,
        payload.status,
        payload.assigned_to,
        payload.assigned_to_user_id,
        payload.assigned_to_email,
        payload.assignee_avatar,
        payload.assignee_initials,
        payload.created_by,
        payload.created_by_user_id,
        payload.created_by_email,
        payload.due_label,
        firmId,
        workspaceId,
        JSON.stringify(metadata)
      ]
    );

    const task = result.rows[0];

    await addActivity(task.id, firmId, workspaceId, {
      event_type: "task.created",
      title: "Task created",
      detail: task.title,
      actor_name: task.created_by || "System",
      actor_user_id: task.created_by_user_id,
      actor_email: task.created_by_email,
      actor_initials: initialsFromName(task.created_by || "System"),
      metadata
    });

    emitTaskEvent("task.created", { task });

    res.status(201).json({
      ok: true,
      duplicate: false,
      task,
      dedupe_key: getDedupeKey(metadata)
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Failed to create task" });
  }
});

router.patch("/:id", async (req, res) => {
  try {
    await ensureTaskCollaborationTables();

    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      return res.status(400).json({ error: "Invalid task id" });
    }

    const firmId = firmIdFromRequest(req);
    if (!firmId) return res.status(403).json({ error: "Firm access required" });
    const current = await findTaskById(id, firmId);

    if (!current) {
      return res.status(404).json({ error: "Task not found" });
    }

    const metadata = req.body.metadata
      ? { ...(current.metadata || {}), ...normalizeMetadata(req.body.metadata) }
      : current.metadata || {};

    const payload = normalizeTaskPayload(req.body, current);

    const result = await pool.query(
      `
      UPDATE tasks
      SET
        title = $2,
        description = $3,
        source = $4,
        state = $5,
        office = $6,
        priority = $7,
        status = $8,
        assigned_to = $9,
        assigned_to_user_id = $10,
        assigned_to_email = $11,
        assignee_avatar = $12,
        assignee_initials = $13,
        created_by = $14,
        created_by_user_id = $15,
        created_by_email = $16,
        due_label = $17,
        metadata = $18::jsonb,
        updated_at = NOW()
      WHERE id = $1 AND firm_id = $19
      RETURNING *
      `,
      [
        id,
        payload.title,
        payload.description,
        payload.source,
        payload.state,
        payload.office,
        payload.priority,
        payload.status,
        payload.assigned_to,
        payload.assigned_to_user_id,
        payload.assigned_to_email,
        payload.assignee_avatar,
        payload.assignee_initials,
        payload.created_by,
        payload.created_by_user_id,
        payload.created_by_email,
        payload.due_label,
        JSON.stringify(metadata),
        firmId
      ]
    );

    const updated = result.rows[0];

    const activity = await addActivity(id, firmId, current.workspace_id, {
      event_type: "task.updated",
      title: taskActivityTitle(current, updated),
      detail: req.body.activity_detail || "Task fields updated",
      actor_name: text(req.body.actor_name) || text(req.body.updated_by) || updated.assigned_to || "System",
      actor_user_id: text(req.body.actor_user_id) || null,
      actor_email: text(req.body.actor_email) || null,
      metadata: {
        before: {
          status: current.status,
          assigned_to: current.assigned_to,
          priority: current.priority
        },
        after: {
          status: updated.status,
          assigned_to: updated.assigned_to,
          priority: updated.priority
        }
      }
    });

    emitTaskEvent("task.updated", {
      task: updated,
      activity
    });

    res.json({ ok: true, task: updated });
  } catch (err) {
    res.status(500).json({ error: err.message || "Failed to update task" });
  }
});

router.put("/:id", async (req, res) => {
  return res.status(405).json({ error: "Use PATCH for task updates" });
});

export default router;
