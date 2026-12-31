// Map-only bounded read. Preserve the published-scan precedence and legacy
// suppression of donors_read; do not mutate or request provider data.
export const MAP_DONOR_SCHEMA = "sr1322-map-donor-preview-v1";
const STATES = new Set("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" "));
const CYCLES = new Set(["2026","2028","2030","2032"]);
const fail = (code, statusCode) => Object.assign(new Error(code), {code,statusCode});
export function parseMapDonorQuery(query) {
  if (!query || Object.keys(query).some(k => !["state","cycle","candidate_id"].includes(k)) ||
      !STATES.has(query.state) || !CYCLES.has(query.cycle) ||
      typeof query.candidate_id !== "string" || !/^(?:[HSP]\d[A-Z]{2}\d{5}|P\d{8})$/.test(query.candidate_id)) {
    throw fail("INVALID_MAP_DONOR_SCOPE",400);
  }
  return {state:query.state, cycle:Number(query.cycle), candidate_id:query.candidate_id};
}

// Only current publications for the requested year enter the snapshot branch.
// The winner is still chosen across ALL eligible published scopes; matching
// rows from a losing scope never substitute for an absent winner.
export const MAP_DONOR_SQL = `
WITH matching AS MATERIALIZED (
  SELECT d.row_id, d.scan_id, d.committee_id, d.payload, d.amount, d.contributions
  FROM public.money_donor_snapshots d
  JOIN public.money_import_scans s ON s.id=d.scan_id AND s.cycle=$1
  WHERE d.payload->>'cycle'=$1::integer::text AND d.payload->>'state'=$2
    AND EXISTS (
      SELECT 1 FROM public.money_import_checkpoints c
      WHERE c.published_scan_id=d.scan_id AND c.lane='donors' AND c.cycle=$1
    )
), winners AS MATERIALIZED (
  SELECT committee_id, public.money_published_scan('donors',$1,committee_id) AS scan_id
  FROM (SELECT DISTINCT committee_id FROM matching) committees
), visible AS (
  SELECT d.id, d.donor_name, d.name, d.donor_type, d.state, d.amount,
    d.relationship_strength, d.candidate_id, d.committee_name, d.committee_id,
    d.occupation, d.employer, d.city, d.postal_code, d.source, d.contribution_count
  FROM public.donors d
  WHERE d.cycle=$1 AND d.state=$2
    AND (d.source IS DISTINCT FROM 'fec_schedule_a' OR NOT EXISTS (
      SELECT 1 FROM public.money_import_checkpoints c
      WHERE c.lane='donors' AND c.cycle=$1 AND c.published_scan_id IS NOT NULL
    ))
  UNION ALL
  SELECT -d.row_id, d.payload->>'donor_name', d.payload->>'name', d.payload->>'donor_type',
    d.payload->>'state', d.amount, d.payload->>'relationship_strength',
    d.payload->>'candidate_id', d.payload->>'committee_name', d.committee_id,
    d.payload->>'occupation', d.payload->>'employer', d.payload->>'city',
    d.payload->>'postal_code', d.payload->>'source', d.contributions
  FROM matching d JOIN winners w ON w.committee_id=d.committee_id AND w.scan_id=d.scan_id
)
SELECT *, CASE WHEN candidate_id=$3 THEN 1 ELSE 0 END AS candidate_match
FROM visible
ORDER BY candidate_match DESC, amount DESC NULLS LAST, id DESC
LIMIT 10`;

// Timeout the wait for a pool lease as well; release a late lease rather than
// leaving it checked out. SQL is separately bounded on the server.
async function lease(pool, ms=3000) {
  let timer, expired=false;
  try {
    return await Promise.race([
      Promise.resolve().then(()=>pool.connect()).then(client=>{
        if (expired) { client.release(); throw fail("MAP_DONOR_BUSY",503); }
        return client;
      }),
      new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true; reject(fail("MAP_DONOR_BUSY",503));},ms);})
    ]);
  } finally {clearTimeout(timer);}
}

export async function readMapDonorPreview(pool, query, {leaseTimeoutMs=3000}={}) {
  const scope=parseMapDonorQuery(query);
  let client, reusable=false, result;
  try {
    client=await lease(pool,leaseTimeoutMs);
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '7s'");
    const {rows}=await client.query(MAP_DONOR_SQL,[scope.cycle,scope.state,scope.candidate_id]);
    if (!Array.isArray(rows) || rows.length>10 || rows.some(row =>
      row.state!==scope.state || ![0,1].includes(row.candidate_match) ||
      row.candidate_match!==Number(row.candidate_id===scope.candidate_id))) {
      throw fail("MAP_DONOR_INVALID_RESULT",503);
    }
    const direct=rows.some(r=>r.candidate_match===1);
    const results=(direct?rows.filter(r=>r.candidate_match===1):rows).map(({candidate_match,...row})=>row);
    result={ok:true,schema:MAP_DONOR_SCHEMA,...scope,match_scope:direct?"candidate":results.length?"state":"none",results,returned:results.length,limit:10,complete_inventory:false};
  } catch (err) {
    if (err.code==="57014") throw fail("MAP_DONOR_READ_TIMEOUT",503);
    if (err.code==="MAP_DONOR_BUSY") throw err;
    throw fail("MAP_DONOR_UNAVAILABLE",503);
  } finally {
    if (client) {
      try {await client.query("ROLLBACK"); reusable=true;} catch {reusable=false;}
      client.release(!reusable);
      if (!reusable) throw fail("MAP_DONOR_UNAVAILABLE",503);
    }
  }
  return result;
}
