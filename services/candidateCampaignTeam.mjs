// Candidate team writes are independent of the general/manual profile endpoint.
export const TEAM_FIELDS = Object.freeze([
  "chief_of_staff_name", "campaign_manager_name", "finance_director_name", "political_director_name",
]);
const own = (obj,key) => Object.hasOwn(obj,key);
const object = value => value !== null && typeof value === "object" && !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
function invalid() { return Object.assign(new Error("Invalid campaign team update."), { code:"INVALID_TEAM_UPDATE" }); }
export function parseCampaignTeamUpdate(id,body) {
  if (typeof id !== "string" || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) throw invalid();
  if (!object(body) || Object.keys(body).length !== 2 || !own(body,"changes") || !own(body,"expected") ||
      !object(body.changes) || !object(body.expected)) throw invalid();
  const submitted=Object.keys(body.changes);
  if (!submitted.length || submitted.some(k=>!TEAM_FIELDS.includes(k)) ||
      Object.keys(body.expected).length!==submitted.length || submitted.some(k=>!own(body.expected,k))) throw invalid();
  const fields=TEAM_FIELDS.filter(k=>own(body.changes,k));
  const values=fields.map(k=>{
    const value=body.changes[k];
    if(value===null)return null;
    if(typeof value!=="string" || value.length>200 || /[\x00-\x1f\x7f]/.test(value)) throw invalid();
    return value.trim() || null;
  });
  const expected=fields.map(k=>{
    const value=body.expected[k];
    if(value===null)return null;
    if(typeof value!=="string" || value.length>10000 || value.includes("\0"))throw invalid();
    return value===""?null:value;
  });
  if(fields.some((_,i)=>values[i]===expected[i]))throw invalid();
  return {id:Number(id),fields,values,expected};
}
export async function saveCampaignTeam(pool,id,body){
  const change=parseCampaignTeamUpdate(id,body);
  const {fields,values,expected}=change;
  const bindings=[change.id,...values,...expected];
  // All interpolated identifiers come only from the fixed server allowlist.
  const assignments=fields.map((f,i)=>`${f} = $${i+2}::text`).join(", ");
  const match=fields.map((f,i)=>`NULLIF(candidate_profiles.${f}, '') IS NOT DISTINCT FROM $${2+fields.length+i}::text`).join(" AND ");
  const returned=["candidate_id",...TEAM_FIELDS].join(", ");
  const insertable=expected.every(v=>v===null);
  const write=insertable
    ? `INSERT INTO candidate_profiles (candidate_id, ${fields.join(", ")}, source_label, created_at, updated_at)
       SELECT c.id, ${fields.map((_,i)=>`$${i+2}::text`).join(", ")}, 'manual_edit', NOW(), NOW()
       FROM candidates c WHERE c.id = $1
       ON CONFLICT (candidate_id) DO UPDATE SET ${assignments}, updated_at = NOW()
       WHERE ${match}
       RETURNING ${returned}`
    : `UPDATE candidate_profiles SET ${assignments}, updated_at = NOW()
       WHERE candidate_id = $1 AND ${match}
       RETURNING ${returned}`;
  const result=await pool.query(`WITH written AS (${write})
    SELECT EXISTS (SELECT 1 FROM candidates WHERE id = $1) AS candidate_exists,
           (SELECT row_to_json(written) FROM written) AS team`,bindings);
  const row=result.rows[0];
  if(row?.team && String(row.team.candidate_id)===String(change.id) &&
    TEAM_FIELDS.every(f=>own(row.team,f)&&(row.team[f]===null||typeof row.team[f]==="string"))) {
    return {status:200,body:{ok:true,candidate_id:String(change.id),team:Object.fromEntries(TEAM_FIELDS.map(f=>[f,row.team[f]]))}};
  }
  if(row?.team || typeof row?.candidate_exists!=="boolean")throw new Error("Invalid database response");
  return row.candidate_exists
    ? {status:409,body:{ok:false,error:"Campaign team changed since you opened the editor. Reload the candidate and review the current values.",code:"TEAM_EDIT_CONFLICT"}}
    : {status:404,body:{ok:false,error:"Candidate not found.",code:"CANDIDATE_NOT_FOUND"}};
}
export function createCampaignTeamHandler(pool) {
  return async (req,res)=>{
    try{
      const result=await saveCampaignTeam(pool,req.params.id,req.body);
      return res.status(result.status).json(result.body);
    }catch(error){
      if(error?.code==="INVALID_TEAM_UPDATE")return res.status(400).json({ok:false,error:"Invalid campaign team update.",code:"INVALID_TEAM_UPDATE"});
      // Do not expose database internals or contact values in error output.
      return res.status(500).json({ok:false,error:"Unable to save campaign team. Reload the candidate before retrying.",code:"TEAM_SAVE_FAILED"});
    }
  };
}
