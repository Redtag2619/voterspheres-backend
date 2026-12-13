import {pool} from '../db/pool.js';
import {withVendorRead} from './vendorReadBudget.js';
import {vendorSpendReadSql} from './vendorSpendRead.js';
import {failure,digest,sourceLinks,parsePayeeReference} from './opportunityWorkflow.js';

export const PAYEE_POLICY='Reported FEC payee-name group for one transaction period. A shared reported name can cover different entities. This is an unresolved research lead, not a verified firm, client relationship, unique payment count or spending total. At most 25 saved source rows are shown; complete coverage is not established.';
// Keep the same five-parameter read-wrapper contract as the existing /vendor-fec/spend reader.
export const VENDOR_PAYEE_SQL=`
      SELECT vendor_name,payee_name,cycle,state,payee_state,payee_city,payee_zip,category,
        LEFT(purpose,2000) AS purpose,committee_id,committee_name,disbursement_date,source_updated_at
      FROM vendor_fec_spend_read WHERE cycle=$4 AND vendor_name=$2
        AND ($1::text='' OR state=$1) AND ($3::text='' OR category=$3)
      ORDER BY disbursement_date DESC NULLS LAST,committee_id,payee_name,payee_city,payee_zip,purpose,source_updated_at
      LIMIT $5`;
export function createVendorPayeeReader(db=pool,withRead=withVendorRead,wrap=vendorSpendReadSql){
  return async function read(ref){
    const [cycle,name]=parsePayeeReference(ref.key);
    const rows=await withRead(db,async client=>(await client.query(wrap(VENDOR_PAYEE_SQL),['',name,'',cycle,26])).rows);
    if(!rows.length)throw failure(404,'No saved FEC payee records were found for this exact name and cycle.');
    const sample=rows.slice(0,25);
    const states=[...new Set(sample.map(r=>r.payee_state||r.state).filter(Boolean))].sort();
    const fields={vendor_name:name,cycle,source:'fec_schedule_b',identity_status:'unresolved_payee_group',
      state:states.length===1?states[0]:'',reported_states_in_sample:states,
      source_rows_shown:sample.length,source_rows_truncated:rows.length>25,
      reported_source_rows:sample,research_policy:PAYEE_POLICY};
    const snapshot={reference:ref,name,fields,evidence:{status:'saved_payee_research',records:[],note:PAYEE_POLICY}};
    return {...snapshot,hash:digest(snapshot),links:sourceLinks(ref,fields),policy:PAYEE_POLICY};
  };
}
export const readVendorPayeeOpportunity=createVendorPayeeReader();
