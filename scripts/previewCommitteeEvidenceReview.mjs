import 'dotenv/config';
import {pool} from '../db/pool.js';
import {COMMITTEE_EVIDENCE_CTE,EVIDENCE_REVIEW_NOTE} from '../services/committeeEvidenceReview.js';
let client;
try {
 if(process.argv.length>2)throw Object.assign(new Error('No flags accepted'),{code:'INVALID_PREVIEW_ARGUMENT'});
 client=await pool.connect();await client.query('BEGIN READ ONLY');
 await client.query("SET LOCAL statement_timeout='15s'");
 const result=await client.query(`${COMMITTEE_EVIDENCE_CTE}
 SELECT id,committee_id,cycle,source_payload->>'recipient_name' AS recipient,
 total_amount::text,transaction_count,evidence_copy_count,evidence_source_row_ids,
 evidence_associations,evidence_review_required
 FROM evidence_rows WHERE committee_id=$2 ORDER BY total_amount DESC,id LIMIT 50`,[2026,'C00925701']);
 console.log(JSON.stringify({ok:true,mode:'read_only',committee_id:'C00925701',cycle:2026,
 evidence_groups:result.rows,policy:EVIDENCE_REVIEW_NOTE},null,2));
}catch(error){console.error(JSON.stringify({ok:false,code:error.code||'EVIDENCE_PREVIEW_FAILED'}));process.exitCode=1;}
finally{if(client){await client.query('ROLLBACK').catch(()=>{});client.release();}await pool.end();}
