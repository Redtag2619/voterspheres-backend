// Expected coverage limitations stay visible without claiming a completed zero scan.
export function classifyPacIssue(code) {
  if (code === 'PAC_NO_LINKED_AUTHORIZED_COMMITTEES') return {expected:true,status:'no_qualifying_committee',retryMs:7*86400000};
  if (['PAC_AMBIGUOUS_COMMITTEE_LINK','PAC_COMMITTEE_LINK_REQUIRES_REVIEW'].includes(code)) return {expected:true,status:'attribution_review_required',retryMs:7*86400000};
  return {expected:false,status:'failed',retryMs:3600000};
}
// Cycle activity is persisted in existing updated_at values: service the least
// recently touched eligible cycle first, then resume work inside that cycle.
// Ambiguous attribution is excluded until an operator reviews and explicitly
// restarts that candidate. No error, cursor, or publication is erased here.
export const PAC_JOB_SELECTION_SQL = `SELECT *,cutoff::text AS cutoff FROM pac_coverage_jobs j
 WHERE cycle=ANY($1::int[]) AND (cardinality($2::text[])=0 OR candidate_id=ANY($2::text[]))
 AND NOT(candidate_id||':'||cycle::text=ANY($3::text[]))
 AND COALESCE(last_error,'') NOT IN ('PAC_AMBIGUOUS_COMMITTEE_LINK','PAC_COMMITTEE_LINK_REQUIRES_REVIEW')
 AND (next_due_at IS NULL OR next_due_at<=now())
 ORDER BY (SELECT MAX(activity.updated_at) FROM pac_coverage_jobs activity WHERE activity.cycle=j.cycle),
 (phase<>'finished' AND pages>0) DESC,updated_at,candidate_id,cycle LIMIT 1`;
export const PAC_MONITOR_SQL = `SELECT cycle,COUNT(*)::int AS total,
 COUNT(*) FILTER(WHERE phase<>'finished' AND pages=0 AND last_error IS NULL)::int AS queued,
 COUNT(*) FILTER(WHERE phase<>'finished' AND pages>0 AND last_error IS NULL)::int AS in_progress,
 COUNT(*) FILTER(WHERE phase='finished' AND last_error IS NULL)::int AS finished,
 COUNT(*) FILTER(WHERE last_error='PAC_NO_LINKED_AUTHORIZED_COMMITTEES')::int AS no_qualifying_committee,
 COUNT(*) FILTER(WHERE last_error IN ('PAC_AMBIGUOUS_COMMITTEE_LINK','PAC_COMMITTEE_LINK_REQUIRES_REVIEW'))::int AS attribution_review_required,
 COUNT(*) FILTER(WHERE last_error IS NOT NULL AND last_error NOT IN ('PAC_NO_LINKED_AUTHORIZED_COMMITTEES','PAC_AMBIGUOUS_COMMITTEE_LINK','PAC_COMMITTEE_LINK_REQUIRES_REVIEW'))::int AS failed,
 COUNT(*) FILTER(WHERE published_scan_id IS NOT NULL)::int AS published,
 MIN(published_at) AS oldest_publication,MAX(updated_at) AS latest_progress
 FROM pac_coverage_jobs GROUP BY cycle ORDER BY cycle`;
