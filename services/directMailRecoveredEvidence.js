import fs from 'node:fs';
const bundle=JSON.parse(fs.readFileSync(new URL('../data/directMailRecoveredEvidence.json',import.meta.url),'utf8'));
export const RECOVERED_SCOPE='Three observed Schedule B records for CASTEN FOR CONGRESS (C00648493), transaction period 2026, dated February 17, March 4 and March 23. Not complete firm activity or current-client verification.';
export function validateRecoveredEvidence(data){
 if(data?.mode!=='offline_pivot_evidence_display_preview'||data.proposed_firm?.directory_id!=='web:thepivot.com'||data.payments?.length!==3||!Number.isFinite(Date.parse(data.source_dates?.recovery)))throw Error('INVALID_RECOVERED_EVIDENCE');
 const expected=[['17345','17356','2026-02-17','57642.32'],['17322','17333','2026-03-04','50595.60'],['17292','17303','2026-03-23','53445.60']];
 const cents=v=>{const m=/^(\d+)(?:\.(\d{1,2}))?$/.exec(String(v));return m?BigInt(m[1])*100n+BigInt((m[2]||'').padEnd(2,'0')):null;};
 for(const [id,consultant,date,amount]of expected){const p=data.payments.find(p=>p.relationship_id===id);
  if(!p||p.original_consultant_id!==consultant||p.committee_id!=='C00648493'||p.candidate?.fec_id!=='H8IL06139'||p.candidate?.cycle!==2026||p.date!==date||typeof p.amount!=='string'||cents(p.amount)!==cents(amount))throw Error('RECOVERED_EVIDENCE_SCOPE_MISMATCH');
  for(const key of ['sub_id','transaction_id','file_number','stored_image_number','recovered_image_number'])if(typeof p[key]!=='string'||!/^\d+$/.test(p[key]))throw Error('INVALID_RECOVERED_IDENTIFIER');
 }
 for(const key of ['sub_id','transaction_id','relationship_id'])if(new Set(data.payments.map(p=>p[key])).size!==3)throw Error('REPEATED_RECOVERED_IDENTIFIER');
 return data;
}
validateRecoveredEvidence(bundle);
export function getDirectMailRecoveredEvidence(directoryId){
 if(directoryId!=='web:thepivot.com')return null;
 return {status:'limited_recovered_snapshot',directory_id:directoryId,recovered_at:bundle.source_dates.recovery,scope:RECOVERED_SCOPE,
  identity_status:'Proposed display grouping; not an approved database mapping',filing_review_status:'Filing version and amendment chain not reconciled',
  snapshot_sha256:bundle.source_hashes.recovery,payments:structuredClone(bundle.payments),
  note:'These records are a dated recovery snapshot. No consultant records were merged or linked. Historical candidate association is not current-client or committee-authorization verification. No reconciled total is published.'};
}
