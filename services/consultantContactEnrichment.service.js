import pool from "../config/database.js";

function clean(value) {
  if (value === undefined || value === null) return "";
  return String(value).replace(/\s+/g, " ").trim();
}

function num(value, fallback = 0) {
  const next = Number(value);
  return Number.isFinite(next) ? next : fallback;
}

function normalizeWebsite(value) {
  const next = clean(value);
  if (!next) return "";
  if (next.startsWith("http://") || next.startsWith("https://")) return next;
  return `https://${next}`;
}

function normalizeEmail(value) {
  const next = clean(value).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next) ? next : "";
}

function contactStatus({ website, email, phone }) {
  if (website && email && phone) return "complete";
  if (website || email || phone) return "partial";
  return "missing";
}

function confidence({ website, email, phone }) {
  let score = 0;
  if (website) score += 35;
  if (email) score += 35;
  if (phone) score += 20;
  return Math.min(100, score);
}

export async function ensureConsultantContactEnrichmentSchema() {
  await pool.query(`
    ALTER TABLE consultants
      ADD COLUMN IF NOT EXISTS contact_confidence NUMERIC DEFAULT 0,
      ADD COLUMN IF NOT EXISTS contact_source TEXT,
      ADD COLUMN IF NOT EXISTS contact_source_url TEXT,
      ADD COLUMN IF NOT EXISTS contact_verified_at TIMESTAMP,
      ADD COLUMN IF NOT EXISTS contact_enriched_at TIMESTAMP,
      ADD COLUMN IF NOT EXISTS linkedin_url TEXT,
      ADD COLUMN IF NOT EXISTS address TEXT,
      ADD COLUMN IF NOT EXISTS contact_status TEXT DEFAULT 'missing'
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS consultant_contact_enrichment_runs (
      id SERIAL PRIMARY KEY,
      limit_count INTEGER DEFAULT 0,
      dry_run BOOLEAN DEFAULT FALSE,
      attempted INTEGER DEFAULT 0,
      updated INTEGER DEFAULT 0,
      skipped INTEGER DEFAULT 0,
      source TEXT DEFAULT 'system',
      failures JSONB DEFAULT '[]'::jsonb,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
}

export async function getConsultantContactEnrichmentStatus() {
  await ensureConsultantContactEnrichmentSchema();

  const summary = await pool.query(`
    SELECT
      COUNT(*)::int AS total_consultants,
      COUNT(*) FILTER (WHERE COALESCE(website, '') <> '')::int AS with_website,
      COUNT(*) FILTER (WHERE COALESCE(email, '') <> '')::int AS with_email,
      COUNT(*) FILTER (WHERE COALESCE(phone, '') <> '')::int AS with_phone,
      COUNT(*) FILTER (WHERE contact_status = 'complete')::int AS complete_contacts,
      COUNT(*) FILTER (WHERE contact_status = 'partial')::int AS partial_contacts,
      COUNT(*) FILTER (WHERE contact_status = 'missing' OR contact_status IS NULL)::int AS missing_contacts,
      ROUND(AVG(COALESCE(contact_confidence, 0))::numeric, 2) AS avg_contact_confidence,
      MAX(contact_enriched_at) AS last_enriched_at
    FROM consultants
  `);

  return { ok: true, summary: summary.rows[0] || {} };
}

export async function getConsultantsNeedingContactEnrichment(options = {}) {
  await ensureConsultantContactEnrichmentSchema();

  const limit = Math.min(Math.max(num(options.limit, 50), 1), 250);

  const result = await pool.query(
    `
      SELECT *
      FROM consultants
      WHERE COALESCE(contact_status, 'missing') <> 'complete'
         OR COALESCE(contact_confidence, 0) < 80
      ORDER BY COALESCE(total_fec_disbursements, 0) DESC, name ASC
      LIMIT $1
    `,
    [limit]
  );

  return { ok: true, results: result.rows };
}

// This legacy path generated domains and mailboxes from names. Keep the API
// explicit while preserving existing records until a sourced import is reviewed.
function requireSourcedContactReview(){
  throw Object.assign(new Error("Automatic contact guessing is disabled. Use a reviewed, source-backed contact import."),{code:"CONTACT_SOURCE_REVIEW_REQUIRED",statusCode:409,status:409});
}
export async function enrichConsultantContact(){return requireSourcedContactReview();}
export async function enrichConsultantContactsBatch(){return requireSourcedContactReview();}
