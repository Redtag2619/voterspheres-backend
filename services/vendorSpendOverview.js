import { vendorSpendReadCte } from "./vendorSpendRead.js";

// Match the existing endpoint filters and publication precedence. The summary
// is calculated before row limits; it is not a national filing-completeness claim.
export const vendorSpendWhereSql = `
    WHERE
      ($1 = '' OR COALESCE(state, '') = $1 OR COALESCE(payee_state, '') = $1)
      AND ($2 = '' OR (
        COALESCE(vendor_name, '') ILIKE '%' || $2 || '%'
        OR COALESCE(payee_name, '') ILIKE '%' || $2 || '%'
        OR COALESCE(committee_name, '') ILIKE '%' || $2 || '%'
        OR COALESCE(purpose, '') ILIKE '%' || $2 || '%'
        OR COALESCE(category, '') ILIKE '%' || $2 || '%'
      ))
      AND ($3 = '' OR COALESCE(category, '') = $3)
      AND cycle = $4
  `;
const whereSql = vendorSpendWhereSql;
const groups = [
  `SELECT
          vendor_name,
          MIN(payee_name) AS payee_name,
          COALESCE(MAX(state), MAX(payee_state), 'National') AS state,
          COALESCE(MAX(category), 'Campaign Operations') AS category,
          COALESCE(SUM(amount), 0)::numeric AS contract_value,
          COUNT(*)::int AS transaction_count,
          COUNT(DISTINCT committee_id)::int AS committee_count,
          COUNT(DISTINCT state)::int AS state_count,
          MAX(disbursement_date) AS last_spend_date,
          MAX(source_updated_at) AS source_updated_at,
          'fec_schedule_b' AS source,
          STRING_AGG(DISTINCT committee_name, ', ' ORDER BY committee_name) AS committee_clients,
          STRING_AGG(DISTINCT purpose, '; ' ORDER BY purpose) AS services
        FROM vendor_fec_spend_read
        ${whereSql}
        GROUP BY vendor_name`,
  `SELECT
          COALESCE(category, 'Campaign Operations') AS category,
          COUNT(DISTINCT vendor_name)::int AS vendor_count,
          COUNT(*)::int AS transaction_count,
          COALESCE(SUM(amount), 0)::numeric AS total_amount
        FROM vendor_fec_spend_read
        ${whereSql}
        GROUP BY category`,
  `SELECT
          COALESCE(state, payee_state, 'National') AS state,
          COUNT(DISTINCT vendor_name)::int AS vendor_count,
          COUNT(*)::int AS transaction_count,
          COALESCE(SUM(amount), 0)::numeric AS total_amount
        FROM vendor_fec_spend_read
        ${whereSql}
        GROUP BY COALESCE(state, payee_state, 'National')`,
  `SELECT
          committee_id,
          COALESCE(committee_name, 'Unknown Committee') AS committee_name,
          COUNT(DISTINCT vendor_name)::int AS vendor_count,
          COUNT(*)::int AS transaction_count,
          COALESCE(SUM(amount), 0)::numeric AS total_amount
        FROM vendor_fec_spend_read
        ${whereSql}
        GROUP BY committee_id, committee_name`,
];
const orders = [
  "contract_value DESC, vendor_name ASC", "total_amount DESC",
  "total_amount DESC", "total_amount DESC"
];
const limits = ["$5", "20", "50", "25"];
const names = ["vendors", "categories", "states", "committees"];
export const vendorOverviewReferenceQueries = groups.map((group, i) =>
  `${group} ORDER BY ${orders[i]} LIMIT ${limits[i]}`
);

// All queries share the same transaction-local result. Monetary fields are
// serialized as text before JSON parsing to retain PostgreSQL numeric precision.
export function vendorSpendOverviewSql(mode = process.env.VENDOR_SPEND_QUERY_MODE || "optimized") {
  if (!["optimized", "legacy"].includes(mode)) {
    throw Object.assign(new Error("Invalid vendor read mode"), { code: "INVALID_VENDOR_READ_MODE" });
  }
  const prefix = mode === "optimized" ? vendorSpendReadCte({ cycleScoped: true }) + ","
    : "WITH";
  const grouped = groups.map((group, i) => {
    const source = mode === "legacy" ? group.replace("FROM vendor_fec_spend_read", "FROM public.vendor_fec_spend_read") : group;
    return `overview_${names[i]} AS MATERIALIZED (${source})`;
  });
  const selections = names.map((name, i) => {
    const field = i === 0 ? "contract_value" : "total_amount";
    return `(SELECT COALESCE(jsonb_agg(to_jsonb(r) || jsonb_build_object('${field}', r.${field}::text)
      ORDER BY ${orders[i]}), '[]'::jsonb) FROM
      (SELECT * FROM overview_${name} ORDER BY ${orders[i]} LIMIT ${limits[i]}) r) AS ${name}`;
  });
  return `${prefix}
    ${grouped.join(",\n")}
    SELECT ${selections.join(",\n")},
      (SELECT COUNT(*)::int FROM overview_vendors) AS total_vendors,
      (SELECT COALESCE(SUM(contract_value), 0)::text FROM overview_vendors) AS total_spend,
      (SELECT COUNT(*)::int FROM overview_vendors WHERE last_spend_date::timestamp >= $6::timestamp) AS active_vendors,
      (SELECT COUNT(*)::int FROM overview_states) AS states_covered,
      (SELECT COUNT(*)::int FROM overview_categories) AS categories_covered`;
}

// Convert the date cutoff into a local timestamp, matching the existing
// JavaScript active-status calculation for PostgreSQL DATE values.
export function vendorActiveCutoff(now = Date.now()) {
  const d = new Date(now - 120 * 86400000);
  const z = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth()+1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3,"0")}`;
}

export async function readVendorSpendOverview(db, values, { mode, now = Date.now() } = {}) {
  const result = await db.query(vendorSpendOverviewSql(mode), [...values, vendorActiveCutoff(now)]);
  const row = result.rows[0];
  if (!row || names.some(name => !Array.isArray(row[name])) ||
      ["total_vendors", "active_vendors", "states_covered", "categories_covered"].some(key => !Number.isSafeInteger(row[key]) || row[key] < 0) ||
      typeof row.total_spend !== "string" || !Number.isFinite(Number(row.total_spend))) {
    throw Object.assign(new Error("Invalid spending overview result"), { code: "INVALID_VENDOR_OVERVIEW" });
  }
  return row;
}
