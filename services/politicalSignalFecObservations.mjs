import { assertFirmExists, boundedLimit, requireIndex, insertAtomically, integrityError } from "./politicalSignalIntegrity.mjs";

// The NI.1.2 live preflight confirmed these explicit columns in public.candidates.
// No SELECT *, no contact fields, no guessed fundraising columns.
export const CANDIDATE_OBSERVATIONS_SQL=`
 SELECT id,fec_candidate_id,name,full_name,state,state_code,election_year,
        source_updated_at,last_imported_at,updated_at
 FROM public.candidates
 WHERE fec_candidate_id IS NOT NULL
 ORDER BY updated_at DESC NULLS LAST,id DESC LIMIT $1
`;
export function buildCandidateObservation(row) {
 const id=String(row?.fec_candidate_id??"").trim();
 const cycle=row?.election_year;
 if(!/^(?:[HS]\d[A-Z]{2}\d{5}|P\d{8})$/i.test(id)||!Number.isInteger(cycle)||cycle<1976||cycle>2100||cycle%2!==0)return null;
 const name=String(row.name||row.full_name||id).trim();
 const state=String(row.state||row.state_code||"").trim().toUpperCase();
 if(state&&!/^[A-Z]{2}$/.test(state))return null;
 // Preserve existing fallback key for the actual captured table, without
 // interpreting its historical zero suffix as an observed monetary amount.
 const key=["fec",id,state||"national",cycle,0].join(":");
 const validTime=value=>{
   if(!value)return null;
   const d=new Date(value);return Number.isFinite(d.getTime())?d.toISOString():null;
 };
 const time=validTime(row.source_updated_at)||validTime(row.last_imported_at)||null;
 const score=40+(state?5:0); // legacy score: low severity + FEC + geographic availability
 return {signal_type:"fec",source:"FEC",title:`FEC candidate record: ${name} (${cycle})`,
   summary:`${name} has an FEC-linked candidate record for the ${cycle} cycle. Financial amounts are not supplied by this source.`,
   state:state||null,severity:"low",signal_score:score,risk:score>=42?"Elevated":"Stable",url:null,observed_at:time,
   metadata:{dedupe_key:key,source_table:"candidates",candidate_id:id,candidate_name:name,cycle,amount:null,amount_available:false,source_observed_at:time,ingestion_method:"candidate_record_ni12"}};
}

export function createFecImporter(db) {
 return async function importCandidates({firmId,limit}={}){
   const n=boundedLimit(limit,500,1000);
   const tenant=await assertFirmExists(db,firmId);
   await requireIndex(db);
   let rows;
   try {
     const result=await db.query(CANDIDATE_OBSERVATIONS_SQL,[n]);
     if(!Array.isArray(result.rows))throw integrityError("NI12_FEC_SOURCE_UNAVAILABLE",503);
     rows=result.rows;
   }catch{
     return {ok:false,status:"source_unavailable",source:"FEC",source_table:"candidates",observation_type:"candidate_record",firm_id:tenant,scanned:0,inserted:0,skipped:0,withheld:0,failed:0,amounts_available:false,updated_at:new Date().toISOString()};
   }
   let scanned=0,inserted=0,skipped=0,withheld=0,failed=0;
   for(const row of rows) {
     scanned++;
     const observation=buildCandidateObservation(row);
     if(!observation){withheld++;continue;}
     try {
       if(await insertAtomically(db,tenant,observation))inserted++;else skipped++;
     }catch{failed++;break;}
   }
   const status=failed?(inserted||skipped?"partial_failure":"write_failed"):rows.length===0?"no_source_rows":inserted?"import_complete":"no_new_records";
   return {ok:failed===0,status,source:"FEC",source_table:"candidates",observation_type:"candidate_record",firm_id:tenant,source_rows:rows.length,scanned,inserted,skipped,withheld,failed,unprocessed:rows.length-scanned,amounts_available:false,updated_at:new Date().toISOString()};
 };
}
