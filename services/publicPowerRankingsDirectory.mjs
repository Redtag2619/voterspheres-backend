export const DIRECTORY_SCHEMA = "public-power-rankings-directory-v1";
const cycles = new Set(["2026", "2028", "2030", "2032"]);
const limits = new Set([25, 50, 100]);
const keys = new Set(["cycle", "limit", "offset", "q", "state", "office", "party"]);
const idPattern = /^(?:[HSP][0-9][A-Z]{2}[0-9]{5}|P[0-9]{8})$/;
function invalid() {
  return Object.assign(new Error("Invalid public rankings directory query."), { code: "INVALID_PUBLIC_RANKINGS_QUERY" });
}
function queryText(value, max) {
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw invalid();
  return value.trim();
}
function integer(value, fallback, max) {
  if (value === undefined) return fallback;
  if ((typeof value !== "string" && typeof value !== "number") || !/^(0|[1-9][0-9]*)$/.test(String(value))) throw invalid();
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > max) throw invalid();
  return parsed;
}
export function normalizePublicRankingQuery(raw = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(key => !keys.has(key))) throw invalid();
  if (typeof raw.cycle !== "string" && typeof raw.cycle !== "number") throw invalid();
  const cycle = String(raw.cycle);
  if (!cycles.has(cycle)) throw invalid();
  const limit = integer(raw.limit, 50, 100);
  if (!limits.has(limit)) throw invalid();
  const offset = integer(raw.offset, 0, 1000000);
  if (offset % limit !== 0) throw invalid();
  const state = queryText(raw.state, 2).toUpperCase();
  if (state && !/^[A-Z]{2}$/.test(state)) throw invalid();
  return { cycle: Number(cycle), limit, offset, q: queryText(raw.q, 100), state, office: queryText(raw.office, 60), party: queryText(raw.party, 60) };
}

// Rank the entire eligible cycle BEFORE applying optional filters and page bounds.
// No PAC enrichment, source_payload, contacts, firm data, database writes or provider requests.
export const PUBLIC_RANKINGS_SQL = `
WITH eligible AS (
  SELECT
    UPPER(BTRIM(candidate_id)) AS candidate_id,
    name, state, office, party,
    receipts::numeric AS receipts, cash_on_hand::numeric AS cash_on_hand,
    coverage_end_date, election_year, source,
    ROW_NUMBER() OVER (
      PARTITION BY UPPER(BTRIM(candidate_id))
      ORDER BY coverage_end_date DESC NULLS LAST,
               source_updated_at DESC NULLS LAST,
               updated_at DESC NULLS LAST, created_at DESC NULLS LAST,
               COALESCE(receipts, 0)::numeric DESC,
               COALESCE(cash_on_hand, 0)::numeric DESC,
               name ASC NULLS LAST, state ASC NULLS LAST,
               office ASC NULLS LAST, party ASC NULLS LAST, source ASC NULLS LAST
    ) AS source_row
  FROM fundraising_live
  WHERE election_year = $1
    AND UPPER(BTRIM(candidate_id)) ~ '^(?:[HSP][0-9][A-Z]{2}[0-9]{5}|P[0-9]{8})$'
    AND COALESCE(source, '') ILIKE '%fec%'
    AND (receipts IS NOT NULL OR cash_on_hand IS NOT NULL)
),
national AS (
  SELECT candidate_id, name, state, office, party, receipts, cash_on_hand,
         coverage_end_date, election_year, source,
         (ROW_NUMBER() OVER (
           ORDER BY COALESCE(receipts, 0) DESC, COALESCE(cash_on_hand, 0) DESC,
                    name ASC NULLS LAST, candidate_id ASC
         ))::integer AS rank
  FROM eligible WHERE source_row = 1
),
matched AS (
  SELECT * FROM national
  WHERE ($4 = '' OR POSITION(LOWER($4) IN LOWER(COALESCE(name, ''))) > 0
                 OR POSITION(UPPER($4) IN candidate_id) > 0)
    AND ($5 = '' OR UPPER(BTRIM(COALESCE(state, ''))) = $5)
    AND ($6 = '' OR POSITION(LOWER($6) IN LOWER(COALESCE(office, ''))) > 0
                 OR CASE LOWER($6)
                      WHEN 'house' THEN UPPER(BTRIM(COALESCE(office, ''))) = 'H'
                      WHEN 'senate' THEN UPPER(BTRIM(COALESCE(office, ''))) = 'S'
                      WHEN 'president' THEN UPPER(BTRIM(COALESCE(office, ''))) = 'P'
                      ELSE FALSE END)
    AND ($7 = '' OR POSITION(LOWER($7) IN LOWER(COALESCE(party, ''))) > 0
                 OR CASE LOWER($7)
                      WHEN 'democratic' THEN UPPER(BTRIM(COALESCE(party, ''))) IN ('DEM', 'D')
                      WHEN 'republican' THEN UPPER(BTRIM(COALESCE(party, ''))) IN ('REP', 'R')
                      WHEN 'independent' THEN UPPER(BTRIM(COALESCE(party, ''))) IN ('IND', 'I')
                      ELSE FALSE END)
),
page AS (
  SELECT * FROM matched ORDER BY rank ASC LIMIT $2 OFFSET $3
)
SELECT (SELECT COUNT(*)::integer FROM national) AS total_national,
       (SELECT COUNT(*)::integer FROM matched) AS total_matches,
       COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.rank) FROM page p), '[]'::jsonb) AS results
`;

export async function readPowerRankingsDirectory(raw, read) {
  const query = normalizePublicRankingQuery(raw);
  if (typeof read !== "function") throw Error("Rankings read adapter unavailable.");
  const {cycle, limit, offset, q, state, office, party} = query;
  const result = await read(PUBLIC_RANKINGS_SQL, [cycle, limit, offset, q, state, office, party]);
  if (!Array.isArray(result?.rows) || result.rows.length !== 1) throw Error("Incompatible rankings aggregate response.");
  const {total_national, total_matches, results} = result.rows[0];
  if (!Number.isSafeInteger(total_national) || !Number.isSafeInteger(total_matches) ||
      total_national < 0 || total_matches < 0 || total_matches > total_national ||
      !Array.isArray(results) || results.length !== Math.min(limit, Math.max(total_matches - offset, 0))) {
    throw Error("Incompatible rankings aggregate response.");
  }
  let previous = 0;
  const identities = new Set();
  for (const row of results) {
    if (!row || !idPattern.test(row.candidate_id) || identities.has(row.candidate_id) ||
        Number(row.election_year) !== cycle || !/fec/i.test(String(row.source || "")) ||
        !Number.isSafeInteger(row.rank) || row.rank <= previous || row.rank > total_national ||
        (total_matches === total_national && row.rank !== offset + identities.size + 1)) {
      throw Error("Incompatible ranking row.");
    }
    previous = row.rank;
    identities.add(row.candidate_id);
  }
  return {
    ok: true, schema: DIRECTORY_SCHEMA, cycle, limit, offset,
    filters: {q, state, office, party},
    total_national, total_matches, results,
    generated_at: new Date().toISOString()
  };
}
