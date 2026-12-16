import {savedStageNotes,mergeStageNotes} from './opportunityStageNotes.js';
import {readVendorPayeeOpportunity} from "./vendorPayeeOpportunity.js";
import {pool} from '../db/pool.js';
import {getDirectMailDirectory} from './directMailDirectory.service.js';
import {getSharedConsultantEvidence} from './sharedConsultantEvidence.service.js';
import {STAGES,POLICY,failure,id,text,reference,digest,changes,sourceFields,sourceLinks} from './opportunityWorkflow.js';

const admin=user=>['admin','firm_admin','super_admin','platform_admin'].includes(String(user.role).toLowerCase());
function context(user) { return {firm:id(user?.firm_id),userId:id(user?.id)}; }
const editable=(user,row)=>admin(user)||Number(row.owner_user_id)===Number(user.id);
const tables={candidate:'candidates',consultant:'consultants',vendor:'vendors'};
export function createOpportunityWorkflow(db=pool,{directory=getDirectMailDirectory,evidence=getSharedConsultantEvidence,payee=readVendorPayeeOpportunity}={}) {
  async function readSource(ref,client=db) {
    if(ref.kind==='vendor_payee')return payee(ref);
    let row,profile;
    if(ref.kind==='directory') {
      row=directory({limit:100}).results.find(item=>item.directory_id===ref.key);
    } else {
      // Identifiers come only from this fixed allowlist; source tables are shared public research.
      row=(await client.query(`SELECT * FROM ${tables[ref.kind]} WHERE id=$1`,[id(ref.key)])).rows[0];
      if(ref.kind==='candidate'&&row) profile=(await client.query('SELECT * FROM candidate_profiles WHERE candidate_id=$1',[id(ref.key)])).rows[0];
    }
    if(!row) throw failure(404,'Source record is no longer available.');
    if(row.source==='modeled_baseline'||row.source==='demo'||row.source==='seed') throw failure(400,'This record is not eligible for a source-linked opportunity.');
    const fields=sourceFields(row,profile);
    const name=row.full_name||row.vendor_name||row.name||row.firm_name;
    if(!name) throw failure(400,'Source record has no reported name.');
    let savedEvidence={status:'not_linked',records:[],note:'No exact committee or directory evidence scope is available.'};
    const scope=ref.kind==='directory'?{mode:'directory',firm:ref.key}:
      ref.kind==='candidate'&&/^C\d{8}$/.test(fields.campaign_committee_id||'')&&Number.isInteger(fields.election_year)?
        {mode:'committee',committee:fields.campaign_committee_id,cycle:String(fields.election_year)}:null;
    if(scope)try{
      const result=evidence({...scope,limit:'5'});
      savedEvidence={status:result.scope_status,snapshot_sha256:result.snapshot_sha256,cutoff:result.cutoff,
        total_provider_versions:result.total_provider_versions,has_more:result.has_more,policy:result.policy,
        records:result.records.map(r=>({version_id:r.version_id,fields:r.fields,filing_url:r.filing_url,observations:r.observations}))};
    }catch{savedEvidence={status:'unavailable',records:[],note:'Saved filing evidence could not be read. This does not mean no activity.'};}
    const snapshot={reference:ref,name,fields,evidence:savedEvidence};
    return {...snapshot,hash:digest(snapshot),links:sourceLinks(ref,fields),policy:POLICY};
  }
  async function owner(client,ownerId,firm) {
    const row=(await client.query('SELECT id FROM users WHERE id=$1 AND firm_id=$2 AND is_active IS NOT FALSE',[id(ownerId),firm])).rows[0];
    if(!row) throw failure(400,'Choose an active owner in your firm.');
    return Number(row.id);
  }
  async function workspace(client,workspaceId,firm) {
    if(workspaceId===null||workspaceId===undefined||workspaceId==='')return null;
    const row=(await client.query('SELECT id FROM workspaces WHERE id=$1 AND firm_id=$2',[id(workspaceId),firm])).rows[0];
    if(!row)throw failure(404,'Workspace not found.');
    return Number(row.id);
  }
  async function transaction(work) {
    const client=await db.connect();
    try {await client.query('BEGIN');await client.query("SET LOCAL statement_timeout='5s'");await client.query("SET LOCAL lock_timeout='2s'");const result=await work(client);await client.query('COMMIT');return result;}
    catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
    finally{client.release();}
  }
  async function linked(client,dealId,firm,lock=false) {
    const row=(await client.query(`SELECT l.*,d.title,d.stage,d.notes,d.next_step,d.updated_at,d.organization,d.contact_name,d.email,d.phone,d.state,d.office,d.party
      FROM opportunity_entity_links l JOIN revenue_pipeline_deals d ON d.id=l.deal_id AND d.firm_id=l.firm_id
      WHERE l.deal_id=$1 AND l.firm_id=$2${lock?' FOR UPDATE OF l,d':''}`,[id(dealId),firm])).rows[0];
    if(!row)throw failure(404,'Opportunity not found.');
    if(!Object.hasOwn(row,'stage_notes'))throw failure(503,'Stage notes schema is not installed.');
    return row;
  }
  async function options(user) {
    const {firm}=context(user);
    const owners=await db.query("SELECT id,first_name,last_name,email FROM users WHERE firm_id=$1 AND is_active IS NOT FALSE ORDER BY id",[firm]);
    const workspaces=await db.query('SELECT id,name FROM workspaces WHERE firm_id=$1 ORDER BY id',[firm]);
    return {owners:owners.rows,workspaces:workspaces.rows,stages:STAGES,stage_notes_version:1};
  }
  async function preview(user,input) {context(user);return readSource(reference(input));}
  async function create(user,input) {
    const {firm,userId}=context(user),ref=reference(input);
    return transaction(async client=>{
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`opportunity:${firm}:${ref.kind}:${ref.key}`]);
      const existing=(await client.query('SELECT deal_id FROM opportunity_entity_links WHERE firm_id=$1 AND entity_kind=$2 AND entity_key=$3',[firm,ref.kind,ref.key])).rows[0];
      if(existing)return {deal_id:existing.deal_id,existing:true};
      const source=await readSource(ref,client);
      if(input.source_hash!==source.hash)throw failure(409,'Source information changed. Reload the preview before creating.');
      const ownerId=await owner(client,input.owner_user_id===undefined||input.owner_user_id===''?userId:input.owner_user_id,firm);
      const workspaceId=await workspace(client,input.workspace_id,firm);
      const stage=input.stage||'lead';if(!STAGES.includes(stage))throw failure(400,'Invalid stage.');
      const f=source.fields,title=text(input.title||source.name,300);
      const {entries,notes,next}=mergeStageNotes({stage,stage_notes:{},notes:'',next_step:''},input,stage);
      if(!title)throw failure(400,'Enter an opportunity title.');
      const deal=(await client.query(`INSERT INTO revenue_pipeline_deals
        (firm_id,title,organization,contact_name,email,phone,state,office,party,source,stage,value,probability,next_step,notes,candidate_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'linked_research',$10,NULL,NULL,$11,$12,$13) RETURNING id`,
        [firm,title,source.name,ref.kind==='candidate'?source.name:'',f['profile.email']||f.email||f.contact_email||'',f['profile.phone']||f.phone||'',f.state||f.state_code||'',f.office||'',f.party||'',stage,next,notes,ref.kind==='candidate'?id(ref.key):null])).rows[0];
      await client.query(`INSERT INTO opportunity_entity_links(deal_id,firm_id,entity_kind,entity_key,owner_user_id,workspace_id,created_by_user_id,reviewed_source,stage_notes)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb)`,[deal.id,firm,ref.kind,ref.key,ownerId,workspaceId,userId,JSON.stringify(source),JSON.stringify(entries)]);
      return {deal_id:deal.id,existing:false};
    });
  }
  async function list(user) {
    const {firm}=context(user);
    const result=await db.query(`SELECT d.id,d.title,d.stage,d.next_step,d.updated_at,l.owner_user_id,l.entity_kind,l.entity_key,l.workspace_id,
       u.first_name,u.last_name FROM opportunity_entity_links l JOIN revenue_pipeline_deals d ON d.id=l.deal_id AND d.firm_id=l.firm_id
       LEFT JOIN users u ON u.id=l.owner_user_id AND u.firm_id=l.firm_id
       WHERE l.firm_id=$1 ORDER BY d.updated_at DESC,d.id DESC LIMIT 251`,[firm]);
    return {opportunities:result.rows.slice(0,250),has_more:result.rows.length>250};
  }
  async function get(user,dealId) {
    const {firm}=context(user),row=await linked(db,dealId,firm);
    let current=null,sourceStatus='available';
    try{current=await readSource({kind:row.entity_kind,key:row.entity_key});}catch(error){sourceStatus=error.statusCode===404?'removed':'unavailable';}
    const tasks=await db.query(`SELECT id,title,status,priority,workspace_id FROM public.tasks
      WHERE firm_id=$1 AND metadata->>'opportunity_id'=$2 ORDER BY updated_at DESC,id DESC LIMIT 101`,[firm,String(row.deal_id)]);
    return {stage_notes_version:1,opportunity:{...row,stage_notes:savedStageNotes(row)},can_edit:editable(user,row),source_status:sourceStatus,current_source:current,
      changes:current?changes({...row.reviewed_source?.fields,saved_filing_evidence:row.reviewed_source?.evidence},{...current.fields,saved_filing_evidence:current.evidence}):[],tasks:tasks.rows.slice(0,100),tasks_truncated:tasks.rows.length>100,policy:POLICY};
  }
  async function update(user,dealId,input) {
    const {firm}=context(user);
    return transaction(async client=>{
      const row=await linked(client,dealId,firm,true);
      if(!editable(user,row))throw failure(403,'Only the opportunity owner or a firm administrator can edit.');
      if(Number(input.revision)!==Number(row.revision))throw failure(409,'Another update was saved. Reload before saving your changes.');
      const stage=input.stage??row.stage;if(!STAGES.includes(stage))throw failure(400,'Invalid stage.');
      const title=text(input.title??row.title,300);
      const {entries,notes,next}=mergeStageNotes(row,input,stage);
      if(!title)throw failure(400,'Enter an opportunity title.');
      const ownerId=await owner(client,input.owner_user_id??row.owner_user_id,firm);
      let reviewed=row.reviewed_source;
      if(input.review_source_hash) {
        const source=await readSource({kind:row.entity_kind,key:row.entity_key},client);
        if(source.hash!==input.review_source_hash)throw failure(409,'The source changed again. Reload before marking reviewed.');
        reviewed=source;
      }
      await client.query('UPDATE revenue_pipeline_deals SET title=$1,stage=$2,notes=$3,next_step=$4,updated_at=NOW() WHERE id=$5 AND firm_id=$6',[title,stage,notes,next,row.deal_id,firm]);
      await client.query('UPDATE opportunity_entity_links SET owner_user_id=$1,reviewed_source=$2::jsonb,stage_notes=$5::jsonb,revision=revision+1,updated_at=NOW() WHERE deal_id=$3 AND firm_id=$4',[ownerId,JSON.stringify(reviewed),row.deal_id,firm,JSON.stringify(entries)]);
      return {deal_id:row.deal_id};
    });
  }
  async function createTask(user,dealId,input) {
    const {firm,userId}=context(user);
    return transaction(async client=>{
      const row=await linked(client,dealId,firm,true);
      if(!editable(user,row))throw failure(403,'Only the opportunity owner or a firm administrator can create follow-up tasks.');
      const title=text(input.title||row.next_step||'',500);if(!title)throw failure(400,'Enter a task title or next step.');
      const key=text(input.request_id||'',100);if(!/^[a-zA-Z0-9-]{16,100}$/.test(key))throw failure(400,'Missing task request ID.');
      const existing=(await client.query("SELECT id FROM public.tasks WHERE firm_id=$1 AND metadata->>'opportunity_request_id'=$2 AND metadata->>'opportunity_id'=$3 LIMIT 1",[firm,key,String(row.deal_id)])).rows[0];
      if(existing)return {task_id:existing.id,existing:true};
      const assigned=await owner(client,row.owner_user_id,firm);
      await workspace(client,row.workspace_id,firm);
      const task=(await client.query(`INSERT INTO public.tasks(title,description,source,state,office,priority,status,assigned_to_user_id,created_by_user_id,firm_id,workspace_id,metadata,created_at,updated_at)
        VALUES($1,$2,'opportunity','', '', 'medium','open',$3,$4,$5,$6,$7::jsonb,NOW(),NOW()) RETURNING id`,
        [title,`Follow-up for opportunity #${row.deal_id}: ${row.title}`,String(assigned),String(userId),firm,row.workspace_id,JSON.stringify({opportunity_id:String(row.deal_id),opportunity_request_id:key,entity_kind:row.entity_kind,entity_key:row.entity_key})])).rows[0];
      return {task_id:task.id,existing:false};
    });
  }
  return {options,preview,create,list,get,update,createTask};
}
export const opportunityWorkflow=createOpportunityWorkflow();
