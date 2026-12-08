// This is a display grouping, NOT transaction deduplication or amendment reconciliation.
// Missing provider transaction identity means matching payloads remain review items.
export const COMMITTEE_EVIDENCE_CTE = `
WITH evidence_source AS (
 SELECT r.*,c.fec_candidate_id AS linked_fec_candidate_id
 FROM consultant_candidate_relationships r LEFT JOIN candidates c ON c.id=r.candidate_id
 WHERE r.cycle=$1
), evidence_keyed AS (
 SELECT s.*,CASE WHEN source='fec_schedule_b' AND jsonb_typeof(source_payload)='object'
 AND NULLIF(source_payload->>'recipient_name','') IS NOT NULL
 AND NULLIF(source_payload->>'image_number','') IS NOT NULL
 AND NULLIF(source_payload->>'date','') IS NOT NULL
 AND source_payload ? 'amount'
 THEN jsonb_build_array(cycle,TRIM(committee_id),source,source_payload,total_amount,
 transaction_count,first_disbursement_date,last_disbursement_date,category,purpose,
 candidate_name,candidate_state,candidate_office,candidate_party)::text
 ELSE 'unmatched-row:'||id::text END AS evidence_group_key
 FROM evidence_source s
), evidence_groups AS (
 SELECT evidence_group_key,COUNT(*)::int AS evidence_copy_count,
 ARRAY_AGG(id ORDER BY id) AS evidence_source_row_ids,
 jsonb_agg(DISTINCT jsonb_build_object('candidate_id',candidate_id,
 'fec_candidate_id',linked_fec_candidate_id,'name',candidate_name,
 'state',candidate_state,'party',candidate_party)) AS evidence_associations,
 MIN(id) AS representative_id FROM evidence_keyed GROUP BY evidence_group_key
), evidence_rows AS (
 SELECT k.*,g.evidence_copy_count,g.evidence_source_row_ids,g.evidence_associations,
 (g.evidence_copy_count>1 OR (k.source='fec_schedule_b' AND k.transaction_count>1)) AS evidence_review_required
 FROM evidence_keyed k JOIN evidence_groups g ON g.representative_id=k.id
)`;
export const EVIDENCE_REVIEW_NOTE='Matching stored source payloads are grouped for review. Candidate associations are preserved. Financial totals and model scores affected by repeated payloads are withheld; no transaction deduplication or record deletion has occurred.';
export function markEvidenceReview(row){
 if(!row.evidence_review_required)return row;
 return {...row,total_amount:null,consultant_activity_amount:null,exposure_score:null,
 exposure_tier:'Evidence review required',severity:'review',evidence_review_note:EVIDENCE_REVIEW_NOTE,
 narrative:EVIDENCE_REVIEW_NOTE};
}
