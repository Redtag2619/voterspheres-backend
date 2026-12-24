/** Pure FEC reliability telemetry and read-only reporting helpers. */
export const FEC_TELEMETRY_VERSION = 2;
const DEFAULT_CYCLES = [2026, 2028, 2030];
const HOUR = 3600000;

function validCycle(raw) {
  const value = String(raw ?? '').trim();
  if (!/^\d{4}$/.test(value)) throw new Error('Invalid FEC monitor cycle');
  const n = Number(value);
  if (n < 2026 || n > 9998 || n % 2) throw new Error('Invalid FEC monitor cycle');
  return n;
}

export function monitorConfig(env = process.env) {
  const legacy = validCycle(env.FEC_DEFAULT_CYCLE ?? 2026);
  const cycles = env.FEC_MONITOR_CYCLES === undefined
    ? [...new Set([...DEFAULT_CYCLES, legacy])]
    : [...new Set(String(env.FEC_MONITOR_CYCLES).split(',').map(validCycle))];
  if (!cycles.length || cycles.length > 16) throw new Error('Invalid FEC monitor cycles');
  cycles.sort((a, b) => a - b);
  const hours = Number(env.JOB_STALE_HOURS ?? 30);
  const dataDays = Number(env.POLLING_STALE_DAYS ?? 14);
  const maxMinutes = Number(env.JOB_MAX_RUNTIME_MINUTES ?? 120);
  if ([hours, dataDays, maxMinutes].some(n => !Number.isFinite(n) || n <= 0))
    throw new Error('Invalid monitoring thresholds');
  return { cycles, primaryCycle: cycles.includes(legacy) ? legacy : cycles[0], hours, dataDays, maxMinutes };
}

export function safeFailureCode(error) {
  const code = String(error?.code ?? '');
  return /^[A-Z0-9_]{2,96}$/.test(code) ? code : 'SYNC_FAILED';
}
export function safeProviderStatus(error) {
  const n = Number(error?.providerStatus);
  return Number.isInteger(n) && n >= 100 && n <= 599 ? n : null;
}
export function runningSummary(cycle) {
  return {cycle, status:'running', fec_cron_telemetry_version:FEC_TELEMETRY_VERSION};
}
export function failedSummary(cycle, error) {
  return {cycle, status:'failed', code:safeFailureCode(error), provider_status:safeProviderStatus(error), fec_cron_telemetry_version:FEC_TELEMETRY_VERSION};
}
export function finalSummary(cycle, result) {
  return {
    cycle, status:result.status, fetched:result.fetched, stored:result.fundraising_stored,
    pac_skipped_candidates:result.pac_skipped_candidates,
    ...(typeof result.preserved_existing === 'boolean' ? {preserved_existing:result.preserved_existing} : {}),
    contacts:'not implemented; intentionally disabled', fec_cron_telemetry_version:FEC_TELEMETRY_VERSION
  };
}
export function finalDisposition(result) {
  const status = result?.ok === true && result.status === 'completed' ? 'complete' : 'degraded';
  const expectedPartial = result?.ok === true &&
    ['completed_with_skipped_pac','no_data'].includes(result.status);
  return {status, exitCode: status === 'complete' || expectedPartial ? 0 : 1};
}

const rowFields = 'id, status, started_at, completed_at, summary';
const successfulCondition = "(status='complete' OR (status='degraded' AND summary->>'status'='completed_with_skipped_pac'))";
export const FEC_TELEMETRY_SQL = Object.freeze({
  latest: `SELECT ${rowFields} FROM production_job_runs
    WHERE job_name='fec-sync' AND summary->>'cycle'=$1
    ORDER BY started_at DESC NULLS FIRST,id DESC LIMIT 1`,
  successful: `SELECT ${rowFields} FROM production_job_runs
    WHERE job_name='fec-sync' AND summary->>'cycle'=$1 AND ${successfulCondition}
      AND completed_at IS NOT NULL
    ORDER BY completed_at DESC,started_at DESC NULLS LAST,id DESC LIMIT 1`,
  // An unknown-cycle problem cannot safely be attributed to any one monitored cycle.
  // Valid four-digit even cycles outside this monitor's filter are not "unscoped".
  unknown: `SELECT ${rowFields} FROM production_job_runs WHERE job_name='fec-sync'
    AND COALESCE(summary->>'cycle','') !~ '^[1-9][0-9]{2}[02468]$'
    AND COALESCE(status,'') NOT IN ('complete','completed')
    ORDER BY started_at DESC NULLS FIRST,id DESC LIMIT 1`
});

const stamp = value => value == null ? NaN : new Date(value).getTime();
const positiveTimestamp = (value, now) => Number.isFinite(stamp(value)) && stamp(value) <= now;
const isPartial = row => row?.status === 'degraded' && row.summary?.status === 'completed_with_skipped_pac';

export function evaluateCycle(cycle, latest, successful, config, now = Date.now()) {
  const alerts = [], warnings = [], label = `fec-sync/${cycle}`;
  if (!latest) alerts.push(`${label}: no recorded run`);
  else if (isPartial(latest)) warnings.push(`${label}: fundraising refreshed; PAC coverage is partial`);
  else if (latest.status === 'degraded' && latest.summary?.status === 'no_data')
    warnings.push(`${label}: provider returned no data; stored evidence was preserved`);
  else if (latest.status === 'running') {
    if (!positiveTimestamp(latest.started_at, now) || now - stamp(latest.started_at) > config.maxMinutes * 60000)
      alerts.push(`${label}: running beyond allowed runtime or invalid start timestamp`);
    else warnings.push(`${label}: run in progress`);
  } else if (!['complete','completed'].includes(latest.status)) {
    const status = ['failed','degraded'].includes(latest.status) ? latest.status : 'unknown';
    alerts.push(`${label}: latest status ${status}`);
  }
  const fresh = positiveTimestamp(successful?.completed_at, now) &&
    now - stamp(successful.completed_at) <= config.hours * HOUR;
  if (!fresh) alerts.push(`${label}: successful run is missing or older than ${config.hours} hours (or timestamp invalid)`);
  return { latest:latest ?? null, latest_successful_at:successful?.completed_at ?? null,
    freshness: fresh ? 'current' : 'missing_or_stale', alerts, warnings };
}

export function evaluateUnknown(unknown, successfulByCycle, cycles, now = Date.now()) {
  if (!unknown) return {status:'none', latest:null, alerts:[], warnings:[]};
  // Only a later clean/accepted-partial execution for EVERY monitored cycle
  // can supersede a historical unknown-cycle issue without guessing its cycle.
  const start = stamp(unknown.started_at);
  const recovered = positiveTimestamp(unknown.started_at, now) && cycles.every(c => {
    const row = successfulByCycle[c];
    return positiveTimestamp(row?.started_at, now) && positiveTimestamp(row?.completed_at, now) &&
      stamp(row.started_at) > start && stamp(row.completed_at) >= stamp(row.started_at);
  });
  const latest = {id:unknown.id,status:unknown.status,started_at:unknown.started_at,completed_at:unknown.completed_at};
  return recovered
    ? {status:'historical_superseded_for_monitored_cycles',latest,alerts:[],
       warnings:['fec-sync: historical unscoped issue retained; every monitored cycle has a later successful run']}
    : {status:'unresolved',latest,warnings:[],
       alerts:['fec-sync: unresolved failed, running or incomplete execution without valid cycle telemetry; review job history']};
}

export async function readFecTelemetry(client, config, now = Date.now()) {
  const exists = (await client.query("SELECT to_regclass($1) AS name", ['public.production_job_runs'])).rows[0]?.name;
  const byCycle = {}, successfulByCycle = {}, alerts = [], warnings = [];
  if (!exists) return {byCycle,primaryLatest:null,unknown:{status:'unavailable',latest:null},
    alerts:['fec-sync: monitoring table unavailable'],warnings};
  for (const cycle of config.cycles) {
    const latest = (await client.query(FEC_TELEMETRY_SQL.latest,[String(cycle)])).rows[0] ?? null;
    const successful = (await client.query(FEC_TELEMETRY_SQL.successful,[String(cycle)])).rows[0] ?? null;
    successfulByCycle[cycle] = successful;
    const evaluated = evaluateCycle(cycle,latest,successful,config,now);
    byCycle[cycle] = evaluated;
    alerts.push(...evaluated.alerts); warnings.push(...evaluated.warnings);
  }
  const unknown = evaluateUnknown((await client.query(FEC_TELEMETRY_SQL.unknown)).rows[0], successfulByCycle, config.cycles, now);
  alerts.push(...unknown.alerts); warnings.push(...unknown.warnings);
  return {byCycle, primaryLatest:byCycle[config.primaryCycle]?.latest ?? null, unknown, alerts, warnings};
}
