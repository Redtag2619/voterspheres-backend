import { pool } from "../db/pool.js";

const LIMIT = 50;
const fail = (message, statusCode) => Object.assign(new Error(message), { statusCode });
export function overviewId(value) {
  const s = String(value ?? "");
  return /^[1-9]\d*$/.test(s) && Number.isSafeInteger(Number(s)) ? s : null;
}
export function overviewUrl(value) {
  try { const u = new URL(value); return ["https:","http:"].includes(u.protocol) && !u.username && !u.password ? u.href : null; }
  catch { return null; }
}
function text(value, max = 3000) { return typeof value === "string" ? value.slice(0,max) : typeof value === "number" ? String(value) : null; }
function stamp(value) { const n = value ? Date.parse(value) : NaN; return Number.isFinite(n) ? new Date(n).toISOString() : null; }
function object(value) { if (value && typeof value === "object" && !Array.isArray(value)) return value; try { const r=JSON.parse(value); return r && typeof r==='object'&&!Array.isArray(r)?r:{}; } catch { return {}; } }
function task(row) {
  const meta=object(row.metadata);
  return {id:String(row.id),title:text(row.title)||"Untitled task",description:text(row.description),status:text(row.status),priority:text(row.priority),
    owner:text(row.assigned_to_name||row.owner_name||row.assigned_to||meta.owner),due_date:/^\d{4}-\d{2}-\d{2}$/.test(row.due_date||meta.due_date||'')?(row.due_date||meta.due_date):stamp(row.due_date||meta.due_date),
    created_at:stamp(row.created_at),updated_at:stamp(row.updated_at),source:text(row.source),source_url:overviewUrl(row.source_url||meta.source_url)};
}
function signal(row) {
  const meta=object(row.metadata);
  const image=String(row.image_number||meta.image_number||"");
  return {id:String(row.id),title:text(row.title)||"Untitled signal",summary:text(row.summary),severity:text(row.severity||row.risk),
    signal_type:text(row.signal_type),source:text(row.source),created_at:stamp(row.observed_at||row.created_at),updated_at:stamp(row.updated_at),
    source_url:overviewUrl(row.source_url||row.url||meta.source_url||meta.url),
    filing_url:/^\d{10,30}$/.test(image)?`https://docquery.fec.gov/cgi-bin/fecimg/?${image}`:null,
    identity_status:"Not independently verified by this overview"};
}
export function assembleCampaignOverview({workspace, tasks, signals, activity, reports, now = new Date()}) {
  const parts={tasks,signals,activity,reports};
  const collections=Object.fromEntries(Object.entries(parts).map(([key,part])=>[key,{status:part.error?"unavailable":"available",loaded:part.error?null:Math.min(part.rows.length,LIMIT),truncated:!part.error&&part.rows.length>LIMIT}]));
  const taskRows=tasks.error?[]:tasks.rows.slice(0,LIMIT).map(task);
  const signalRows=signals.error?[]:signals.rows.slice(0,LIMIT).map(signal);
  const activityRows=activity.error?[]:activity.rows.slice(0,LIMIT).map(r=>({id:String(r.id),title:text(r.title)||"Campaign activity",status:text(r.status),created_at:stamp(r.created_at),type:text(r.type)}));
  const changes=[
    ...taskRows.map(r=>({key:`task-${r.id}`,kind:"task",id:r.id,title:r.title,detail:r.description,date:r.updated_at||r.created_at,severity:r.priority,reason:`Task status: ${r.status||"not supplied"}`,anchor:`task-${r.id}`})),
    ...signalRows.map(r=>({key:`signal-${r.id}`,kind:"signal",id:r.id,title:r.title,detail:r.summary,date:r.updated_at||r.created_at,severity:r.severity,reason:`Stored signal severity: ${r.severity||"not supplied"}`,anchor:`evidence-${r.id}`})),
    ...activityRows.map(r=>({key:`activity-${r.id}`,kind:"activity",id:r.id,title:r.title,date:r.created_at,reason:`Recorded activity: ${r.type||"type not supplied"}`,anchor:null}))
  ].filter(r=>r.date).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)||a.key.localeCompare(b.key));
  const r=reports.error?null:reports.rows[0];
  return {workspace:{id:String(workspace.id),name:text(workspace.name)||"Campaign workspace",candidate_name:text(workspace.candidate_name),state:text(workspace.state),office:text(workspace.office),cycle:text(workspace.cycle),status:text(workspace.status)},
    fetched_at:now.toISOString(),collections,open_tasks:taskRows,signals:signalRows,changes,
    latest_report:r?{id:String(r.id),workspace_id:String(workspace.id),title:text(r.title)||"Campaign report",report_type:text(r.report_type),status:text(r.status),executive_summary:text(r.executive_summary),created_at:stamp(r.created_at)}:null,
    coverage:"Explicit workspace assignments only. Up to 50 open tasks, 50 signals and 50 activities. Recorded updates are not a before/after change log. State-only and unassigned records are excluded. Source links do not verify identities or reconcile payments."};
}

export async function getCampaignOverview({user={},workspaceId}, database=pool) {
  const firmId=overviewId(user.firm_id||user.firmId||user.firm?.id);
  if(!firmId) throw fail("A signed-in firm context is required.",403);
  const id=overviewId(workspaceId);
  if(!id) throw fail("Select a valid campaign workspace.",400);
  const client=await database.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '5s'");
    const {rows}=await client.query("SELECT id,name,candidate_name,state,office,cycle,status FROM workspaces WHERE id=$1 AND firm_id=$2 LIMIT 1",[id,firmId]);
    if(!rows[0]) throw fail("Campaign workspace not found.",404);
    // Optional collections fail independently. Savepoints keep a missing source
    // from aborting the read-only transaction or masquerading as an empty result.
    async function read(sql) {
      await client.query("SAVEPOINT overview_source");
      try { const result=await client.query(sql,[firmId,id]);await client.query("RELEASE SAVEPOINT overview_source");return {rows:result.rows.map(r=>r.record),error:false}; }
      catch { await client.query("ROLLBACK TO SAVEPOINT overview_source");await client.query("RELEASE SAVEPOINT overview_source");return {rows:[],error:true}; }
    }
    const tasks=await read(`SELECT to_jsonb(t) AS record FROM public.operational_tasks t
      WHERE t.firm_id=$1 AND t.workspace_id=$2
      AND lower(trim(COALESCE(t.status,''))) NOT IN ('complete','completed','done','resolved','closed','cancelled','canceled','archived')
      ORDER BY t.updated_at DESC NULLS LAST,t.created_at DESC NULLS LAST,t.id DESC LIMIT 51`);
    const signals=await read(`SELECT to_jsonb(s) AS record FROM political_signals s
      WHERE s.workspace_id=$2 AND s.firm_id=$1
      AND EXISTS(SELECT 1 FROM workspaces w WHERE w.id=$2 AND w.firm_id=$1::bigint)
      ORDER BY s.created_at DESC NULLS LAST,s.id DESC LIMIT 51`);
    const activity=await read(`SELECT to_jsonb(a) AS record FROM campaign_crm_activities a
      WHERE a.firm_id=$1 AND a.workspace_id=$2 ORDER BY a.created_at DESC NULLS LAST,a.id DESC LIMIT 51`);
    const reports=await read(`SELECT to_jsonb(r) - 'report_body' - 'sections' - 'source_snapshot' AS record FROM intelligence_reports r
      WHERE r.firm_id=$1 AND r.workspace_id=$2 ORDER BY r.created_at DESC NULLS LAST,r.id DESC LIMIT 1`);
    const result=assembleCampaignOverview({workspace:rows[0],tasks,signals,activity,reports});
    await client.query("COMMIT");
    return result;
  } catch(error) { await client.query("ROLLBACK").catch(()=>{});throw error; }
  finally { client.release(); }
}
