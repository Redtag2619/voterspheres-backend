import {createHash} from 'node:crypto';
import {pool} from '../db/pool.js';
import {sendLeadPostmark,postmarkConfig,singleEmail,plainText,mailError} from './postmarkLeadEmail.js';
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function actor(user){
  if(!['platform_admin','super_admin','platform_operator'].includes(String(user?.role).toLowerCase())||!Number.isInteger(Number(user?.id))||Number(user.id)<1)throw mailError(403,'PLATFORM_ACCESS_REQUIRED','Platform operator access required.');
  return Number(user.id);
}
function leadId(value){if(!/^[1-9]\d*$/.test(String(value))||Number(value)>2147483647)throw mailError(400,'INVALID_LEAD','Invalid lead ID.');return Number(value);}
function eventKey(value){const key=String(value);if(!/^[1-9]\d{0,18}$/.test(key)||BigInt(key)>9223372036854775807n)throw mailError(400,'INVALID_EVENT','Invalid email attempt ID.');return key;}
export function signupLink(email,firm,env=process.env){
  let url;try{url=new URL(env.FRONTEND_URL||'https://www.voterspheres.org');}catch{throw mailError(503,'INVALID_FRONTEND_URL','Configure a valid FRONTEND_URL.');}
  if(url.protocol!=='https:'||url.username||url.password)throw mailError(503,'INVALID_FRONTEND_URL','FRONTEND_URL must be an HTTPS address without credentials.');
  const link=new URL('/signup',url);link.searchParams.set('email',email);if(firm)link.searchParams.set('firm_name',String(firm).slice(0,200));return link.href;
}
function result(event,lead){return {ok:true,lead,email_event_id:String(event.id),email_status:event.email_status,email_sent:event.email_status==='accepted',provider_message_id:event.provider_message_id||null,error_code:event.error_code||null,
  message:event.email_status==='accepted'?'Postmark accepted the email for sending. Inbox delivery is not yet confirmed.':event.email_status==='failed'?'The email was not accepted by Postmark. Check the sender configuration or Postmark activity.':event.email_status==='pending'?'This email request is in progress. Check its status before sending again.':'The sending outcome is uncertain. Check Postmark activity before starting another email request.'};}
export function createEnterpriseLeadEmail({db=pool,send=sendLeadPostmark,config=()=>postmarkConfig(),env=process.env}={}){
  async function tx(work){const c=await db.connect();try{await c.query('BEGIN');await c.query("SET LOCAL statement_timeout='5s'");await c.query("SET LOCAL lock_timeout='2s'");const r=await work(c);await c.query('COMMIT');return r;}catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}}
  async function getLead(client,id,lock=false){const lead=(await client.query('SELECT * FROM enterprise_leads WHERE id=$1'+(lock?' FOR UPDATE':''),[leadId(id)])).rows[0];if(!lead)throw mailError(404,'LEAD_NOT_FOUND','Lead not found.');return lead;}
  async function approveIn(client,user,lead){
    const email=singleEmail(lead.email);
    await client.query(`INSERT INTO beta_access_approvals(email,domain,access_type,is_active,approved_by_user_id,approved_by_email,notes,created_at,updated_at)
      VALUES($1,NULL,'email',true,$2,$3,$4,NOW(),NOW())
      ON CONFLICT(LOWER(email)) WHERE email IS NOT NULL DO UPDATE SET is_active=true,access_type='email',domain=NULL,
      approved_by_user_id=EXCLUDED.approved_by_user_id,approved_by_email=EXCLUDED.approved_by_email,notes=EXCLUDED.notes,updated_at=NOW()`,
      [email,actor(user),user.email||null,`Approved from enterprise lead #${lead.id}`]);
    return (await client.query(`UPDATE enterprise_leads SET is_beta_approved=true,
      stage=CASE WHEN stage::text='new' THEN 'qualified' ELSE stage END,
      status=CASE WHEN status::text='new' THEN 'qualified' ELSE status END,updated_at=NOW() WHERE id=$1 RETURNING *`,[lead.id])).rows[0];
  }
  async function approve(user,id){actor(user);return tx(async c=>({ok:true,lead:await approveIn(c,user,await getLead(c,id,true)),message:'This exact email address is approved for the existing signup flow.'}));}
  async function history(user,id){actor(user);await getLead(db,id);const rows=await db.query(`SELECT id,purpose,recipient_email,subject,
      CASE WHEN email_status='pending' AND created_at<NOW()-INTERVAL '2 minutes' THEN 'unknown' ELSE email_status END AS email_status,
      provider_message_id,error_code,review_note,created_at,completed_at FROM enterprise_lead_email_events WHERE lead_id=$1 ORDER BY id DESC LIMIT 20`,[leadId(id)]);return {ok:true,events:rows.rows};}
  async function reviewUnknown(user,id,eventId,note){
    const userId=actor(user),review=plainText(note,1000,'Postmark review note');
    return tx(async c=>{
      await getLead(c,id,true);
      const row=(await c.query(`UPDATE enterprise_lead_email_events SET email_status='unknown_reviewed',reviewed_by_user_id=$1,review_note=$2
        WHERE id=$3 AND lead_id=$4 AND (email_status='unknown' OR (email_status='pending' AND created_at<NOW()-INTERVAL '2 minutes')) RETURNING id`,[userId,review,eventKey(eventId),leadId(id)])).rows[0];
      if(!row)throw mailError(409,'REVIEW_NOT_AVAILABLE','Only an uncertain or stale email attempt can be marked reviewed. Refresh the status first.');
      return {ok:true,message:'Uncertain outcome marked reviewed, without claiming delivery. A new send can now be started.'};
    });
  }
  async function email(user,id,input={},approveFirst=false){
    const userId=actor(user),purpose=input.purpose||'invitation';config();
    if(!['invitation','follow_up'].includes(purpose))throw mailError(400,'INVALID_PURPOSE','Invalid email purpose.');
    const requestId=String(input.request_id||'');if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId))throw mailError(400,'INVALID_REQUEST','A valid email request ID is required.');
    const reservation=await tx(async c=>{
      let lead=await getLead(c,id,true);const recipient=singleEmail(lead.email);
      // A lead lock serializes clicks for this recipient; the request lock also protects reused keys on different leads.
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`lead-email:${userId}:${requestId}`]);
      const existing=(await c.query('SELECT * FROM enterprise_lead_email_events WHERE actor_user_id=$1 AND request_id=$2',[userId,requestId])).rows[0];
      const link=signupLink(recipient,lead.firm_name,env);
      const subject=purpose==='invitation'?'Your VoterSpheres account invitation':plainText(input.subject,200,'Subject');
      if(/[\r\n]/.test(subject))throw mailError(400,'INVALID_SUBJECT','Subject must be one line.');
      const body=purpose==='invitation'?`Hello ${String(lead.full_name||lead.contact_name||'there').slice(0,200)},\n\nYour email address has been approved to register for VoterSpheres.\n\nCreate your account:\n${link}\n\nUse ${recipient} when registering. If you already have a VoterSpheres account, sign in instead.\n\nQuestions? Reply to this email.\n\nVoterSpheres`:
        plainText(input.body,20000,'Message');
      const requestHash=hash({lead:lead.id,recipient,purpose,subject,body,approveFirst});
      if(existing){if(Number(existing.lead_id)!==Number(lead.id)||existing.request_hash!==requestHash)throw mailError(409,'REQUEST_CHANGED','That email request ID was already used for different content. Start a new email request.');return {lead,event:existing,existing:true};}
      // Never automatically duplicate an attempt whose provider outcome has not been confirmed.
      const outstanding=(await c.query("SELECT id FROM enterprise_lead_email_events WHERE lead_id=$1 AND email_status IN ('pending','unknown') LIMIT 1",[lead.id])).rows[0];
      if(outstanding)throw mailError(409,'EMAIL_OUTCOME_UNCONFIRMED','A previous email has an unconfirmed outcome. Check Postmark activity and resolve its status before sending again.');
      if(approveFirst)lead=await approveIn(c,user,lead);
      if(purpose==='invitation'){
        const approved=(await c.query("SELECT id FROM beta_access_approvals WHERE LOWER(email)=LOWER($1) AND access_type='email' AND is_active=true LIMIT 1",[recipient])).rows[0];
        if(!lead.is_beta_approved||!approved)throw mailError(409,'APPROVAL_REQUIRED','Approve this lead first, or use Approve + Invite, before sending the signup invitation.');
        lead=(await c.query('UPDATE enterprise_leads SET has_pending_invite=true,invite_link=$2,updated_at=NOW() WHERE id=$1 RETURNING *',[lead.id,link])).rows[0];
      }
      const event=(await c.query(`INSERT INTO enterprise_lead_email_events(lead_id,actor_user_id,request_id,request_hash,purpose,recipient_email,subject,email_status)
        VALUES($1,$2,$3,$4,$5,$6,$7,'pending') RETURNING *`,[lead.id,userId,requestId,requestHash,purpose,recipient,subject])).rows[0];
      return {lead,event,to:recipient,subject,body,signupUrl:purpose==='invitation'?link:undefined};
    });
    if(reservation.existing)return result(reservation.event,reservation.lead);
    let outcome;try{outcome=await send({to:reservation.to,subject:reservation.subject,body:reservation.body,eventId:reservation.event.id,signupUrl:reservation.signupUrl});}
    catch{outcome={email_status:'unknown',error_code:'EMAIL_OUTCOME_UNKNOWN'};}
    if(!['accepted','failed','unknown'].includes(outcome?.email_status))outcome={email_status:'unknown',error_code:'EMAIL_OUTCOME_UNKNOWN'};
    let event;
    try{event=(await db.query(`UPDATE enterprise_lead_email_events SET email_status=$1,provider_message_id=$2,error_code=$3,completed_at=NOW()
      WHERE id=$4 RETURNING *`,[outcome.email_status,outcome.provider_message_id||null,outcome.error_code||null,reservation.event.id])).rows[0];}
    catch{throw mailError(503,'EMAIL_RESULT_NOT_SAVED','The email may have been accepted, but its status could not be saved. Check Postmark activity; do not retry with a new request ID.');}
    if(!event)throw mailError(503,'EMAIL_RESULT_NOT_SAVED','The email may have been accepted, but its status could not be saved. Check Postmark activity before sending again.');
    return result(event,reservation.lead);
  }
  return {approve,history,email,reviewUnknown};
}
export const enterpriseLeadEmail=createEnterpriseLeadEmail();
