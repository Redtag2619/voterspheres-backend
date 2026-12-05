import crypto from 'node:crypto';
import {normalizeCandidateWebsite} from './candidateWebsiteUrl.js';
export function websiteRepairPlan(row){
 if(!row||String(row.candidate_id)!=='12'||row.fec_candidate_id!=='S6VA00093'||Number(row.cycle)!==2026||row.candidate_website!=='HTTPS://MARKWARNERVA.COM/'||row.campaign_website!=='https://HTTPS://MARKWARNERVA.COM/'||row.admin_locked!==false||row.locked_fields?.campaign_website)throw Error('WEBSITE_REPAIR_PROTECTION_FAILED');
 const after=normalizeCandidateWebsite(row.candidate_website);
 if(after!=='https://markwarnerva.com/')throw Error('UNEXPECTED_REPAIR_DESTINATION');
 const evidence={candidate_id:'12',before:row.campaign_website,after,record:row};
 return {...evidence,plan:crypto.createHash('sha256').update(JSON.stringify(evidence)).digest('hex')};
}
export async function repairCandidateWebsite(client,{apply=false,plan=null}={}){
 await client.query(apply?'BEGIN':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 try{
  await client.query("SET LOCAL statement_timeout = '5s'");await client.query("SET LOCAL lock_timeout = '3s'");
  const result=await client.query(`SELECT c.id::text AS candidate_id,
    to_jsonb(c)->>'fec_candidate_id' AS fec_candidate_id,
    COALESCE(to_jsonb(c)->>'cycle',to_jsonb(c)->>'election_year') AS cycle,
    to_jsonb(c)->>'website' AS candidate_website,
    cp.id::text AS profile_id,cp.campaign_website,cp.admin_locked,cp.locked_fields,
    cp.updated_at::text AS updated_at
    FROM candidates c JOIN candidate_profiles cp ON cp.candidate_id=c.id
    WHERE c.id=$1${apply?' FOR UPDATE OF c,cp':''}`,[12]);
  const proposal=websiteRepairPlan(result.rows[0]);
  if(!apply){await client.query('ROLLBACK');return {ok:true,mode:'preview',...proposal,policy:'Read-only. Candidate 19 and all other records remain untouched. No provider requests.'};}
  if(plan!==proposal.plan)throw Error('PREVIEW_CHANGED');
  const updated=await client.query(`UPDATE candidate_profiles SET campaign_website=$2,updated_at=NOW()
    WHERE candidate_id=$1 AND campaign_website=$3 AND admin_locked=FALSE
    RETURNING candidate_id,campaign_website`,[12,proposal.after,proposal.before]);
  if(updated.rows.length!==1)throw Error('WEBSITE_REPAIR_BLOCKED');
  await client.query('COMMIT');return {ok:true,mode:'repaired',...proposal,policy:'Only candidate 12 profile campaign_website and updated_at changed. Candidate website, contacts, locks and candidate 19 unchanged.'};
 }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
}
