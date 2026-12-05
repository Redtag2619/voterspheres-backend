export function directoryCycles(value = '2026,2024') {
  const parts = String(value).split(',').map(value => value.trim());
  if (!parts.length || parts.length > 20 || parts.some(value => !/^\d{4}$/.test(value) || Number(value) < 2000 || Number(value) > 2200 || Number(value) % 2)) {
    throw Object.assign(new Error('Invalid FEC_CYCLES; use explicit even-numbered years from 2000 through 2200.'), {code:'INVALID_DIRECTORY_CYCLES'});
  }
  return [...new Set(parts.map(Number))];
}

export function dedupeCandidateCycles(candidates) {
  const map = new Map();
  for (const candidate of candidates) {
    if (!/^[HSP][A-Z0-9]{8}$/.test(String(candidate.fec_candidate_id || '')) || !Number.isInteger(candidate.election_year) || candidate.election_year < 2000 || candidate.election_year > 2200 || candidate.election_year % 2) {
      throw Object.assign(new Error('Invalid candidate identity or election year.'), {code:'INVALID_DIRECTORY_IDENTITY'});
    }
    // Last row wins only within the SAME candidate and cycle, preserving prior behavior for exact duplicates.
    map.set(`${candidate.fec_candidate_id}:${candidate.election_year}`, candidate);
  }
  return [...map.values()];
}

export async function checkCandidateCycleStorage(client) {
  const result = await client.query(`
    SELECT i.indexrelid::regclass::text AS name,
      i.indisunique AS unique, i.indisvalid AS valid, i.indisready AS ready,
      i.indimmediate AS immediate, i.indexprs IS NULL AS plain,
      pg_get_expr(i.indpred, i.indrelid) AS predicate,
      ARRAY(SELECT a.attname::text FROM unnest(i.indkey::smallint[]) WITH ORDINALITY AS k(attnum, position)
        JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.attnum
        WHERE k.position <= i.indnkeyatts ORDER BY k.position) AS columns
    FROM pg_index i WHERE i.indrelid = to_regclass('public.candidates')
  `);
  const indexes = result.rows;
  if (indexes.some(row => row.unique && row.columns?.length === 1 && row.columns[0] === 'fec_candidate_id')) {
    throw Object.assign(new Error('Legacy single-FEC-ID unique index blocks separate election years. Review existing cycle-storage migration; no schema changes performed.'), {code:'LEGACY_CANDIDATE_ID_UNIQUENESS'});
  }
  const usable = indexes.some(row => row.unique && row.valid && row.ready && row.immediate && row.plain && row.columns?.length === 2 && ['fec_candidate_id','election_year'].every(key => row.columns.includes(key)) && (!row.predicate || row.predicate.replace(/[()\s"]/g,'').toLowerCase() === 'fec_candidate_idisnotnull'));
  if (!usable) throw Object.assign(new Error('A valid immediate unique index on FEC candidate ID and election year is required. No schema changes performed.'), {code:'CANDIDATE_CYCLE_INDEX_REQUIRED'});
  return {ok:true, policy:'Read-only catalog check. No schema or records changed.'};
}
