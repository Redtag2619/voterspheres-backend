// Select publication winners once per distinct cycle/committee, not per receipt.
// Keep the deployed function as the authority for cutoff/time/scope precedence.
export function vendorSpendReadCte({ cycleScoped = false } = {}) {
  return `WITH vendor_committee_cycles AS MATERIALIZED (
    SELECT DISTINCT b.cycle,b.committee_id FROM public.money_vendor_baseline b${cycleScoped ? " WHERE b.cycle=$4" : ""}
    UNION
    SELECT DISTINCT s.cycle,v.committee_id FROM public.money_vendor_snapshots v
    JOIN public.money_import_scans s ON s.id=v.scan_id
    WHERE ${cycleScoped ? "s.cycle=$4 AND " : ""}EXISTS (SELECT 1 FROM public.money_import_checkpoints c WHERE c.published_scan_id=v.scan_id)
  ), vendor_winners AS MATERIALIZED (
    SELECT cycle,committee_id,public.money_published_scan('vendors',cycle,committee_id) AS scan_id
    FROM vendor_committee_cycles
  ), vendor_visible_payloads AS MATERIALIZED (
    SELECT b.payload FROM public.money_vendor_baseline b
    JOIN vendor_winners w ON w.cycle IS NOT DISTINCT FROM b.cycle
      AND w.committee_id IS NOT DISTINCT FROM b.committee_id
    WHERE w.scan_id IS NULL
    UNION ALL
    SELECT v.payload || jsonb_build_object('source_updated_at',c.published_at,'updated_at',c.published_at)
    FROM vendor_winners w
    JOIN public.money_vendor_snapshots v ON v.scan_id=w.scan_id
      AND v.committee_id IS NOT DISTINCT FROM w.committee_id
    JOIN public.money_import_scans s ON s.id=v.scan_id AND s.cycle IS NOT DISTINCT FROM w.cycle
    JOIN public.money_import_checkpoints c ON c.published_scan_id=v.scan_id
  ), vendor_fec_spend_read AS MATERIALIZED (
    SELECT r.* FROM vendor_visible_payloads p
    CROSS JOIN LATERAL jsonb_populate_record(NULL::public.vendor_fec_spend,p.payload) r
  )`;
}
export function vendorSpendReadSql(sql,mode=process.env.VENDOR_SPEND_QUERY_MODE||'optimized') {
  if(mode==='legacy') return sql;
  if(mode!=='optimized')throw Object.assign(new Error('Invalid vendor read mode'),{code:'INVALID_VENDOR_READ_MODE'});
  return vendorSpendReadCte()+'\n'+sql;
}
