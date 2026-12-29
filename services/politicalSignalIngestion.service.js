import { createTrackedImporter } from "./politicalSignalIngestionHistory.mjs";
import { pool } from "../db/pool.js";
import { createFecImporter } from "./politicalSignalFecObservations.mjs";

// Compatibility export for existing readers. This is now a read-only schema check,
// never CREATE/ALTER/INDEX. The explicit NI.1.2 migration is separate.
export async function ensurePoliticalSignalsTable() {
 await pool.query(`SELECT id,firm_id,workspace_id,signal_type,source,title,summary,state,county,severity,signal_score,risk,url,metadata,observed_at,created_at,updated_at FROM public.political_signals LIMIT 0`);
}

// This captured deployment has no amount fields in fec_candidates or candidates.
// Preserve legacy candidate-observation keys; never label missing amounts as $0,
// fabricate a cycle, or inject finance amounts from an unverified source.
export const importPoliticalSignalsFromFec=createTrackedImporter(pool,"fec",createFecImporter(pool));
