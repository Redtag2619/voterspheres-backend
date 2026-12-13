export const mailError=(statusCode,code,message)=>Object.assign(new Error(message),{statusCode,code});
export function singleEmail(value){
  const email=String(value??'').trim().toLowerCase();
  if(email.length>254||!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email))throw mailError(400,'INVALID_EMAIL','The lead needs one valid email address.');
  return email;
}
export function plainText(value,max,label){
  if(typeof value!=='string'||!value.trim()||value.length>max)throw mailError(400,'INVALID_MESSAGE',`${label} is required and must be at most ${max} characters.`);
  return value.trim();
}
export function postmarkConfig(env=process.env){
  const token=String(env.POSTMARK_SERVER_TOKEN||'').trim();
  if(!token||token==='POSTMARK_API_TEST'||/[\r\n]/.test(token))throw mailError(503,'POSTMARK_NOT_CONFIGURED','Postmark is not configured with a live Server API Token.');
  let from;try{from=singleEmail(env.POSTMARK_FROM_EMAIL||'info@voterspheres.org');}catch{throw mailError(503,'INVALID_SENDER','Configure POSTMARK_FROM_EMAIL as info@voterspheres.org.');}
  if(from!=='info@voterspheres.org')throw mailError(503,'INVALID_SENDER','Configure POSTMARK_FROM_EMAIL as info@voterspheres.org.');
  const stream=String(env.POSTMARK_MESSAGE_STREAM||'outbound').trim();
  if(!/^[a-zA-Z0-9_-]{1,100}$/.test(stream))throw mailError(503,'INVALID_MESSAGE_STREAM','Configure a valid transactional Postmark message stream.');
  return {token,from,stream};
}
const escape=value=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function createPostmarkSender({fetchImpl=globalThis.fetch,env=process.env,timeoutMs=10000}={}){
  return async function send({to,subject,body,eventId,signupUrl}){
    const config=postmarkConfig(env),recipient=singleEmail(to),title=plainText(subject,200,'Subject'),text=plainText(body,20000,'Message');
    if(/[\r\n]/.test(title))throw mailError(400,'INVALID_SUBJECT','Subject must be one line.');
    if(signupUrl){let u;try{u=new URL(signupUrl);}catch{}if(!u||u.protocol!=='https:'||u.username||u.password)throw mailError(400,'INVALID_SIGNUP_URL','Invalid signup URL.');}
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
    let response,data;
    try{
      response=await fetchImpl('https://api.postmarkapp.com/email',{
        method:'POST',redirect:'error',signal:controller.signal,
        headers:{'Content-Type':'application/json','Accept':'application/json','X-Postmark-Server-Token':config.token},
        body:JSON.stringify({From:`VoterSpheres <${config.from}>`,ReplyTo:config.from,To:recipient,Subject:title,
          TextBody:text,HtmlBody:`<div style="font-family:Arial,sans-serif;white-space:pre-wrap">${escape(text)}</div>${signupUrl?`<p><a href="${escape(new URL(signupUrl).href)}">Create your VoterSpheres account</a></p>`:''}`,
          MessageStream:config.stream,Tag:'enterprise-lead',Metadata:{lead_email_event:String(eventId)},TrackOpens:false,TrackLinks:'None'})
      });
      if(response.status>=500||response.status===408) return {email_status:'unknown',error_code:'POSTMARK_OUTCOME_UNKNOWN'};
      data=await response.json();
      if(!response.ok||data?.ErrorCode!==0)return {email_status:'failed',error_code:Number.isInteger(data?.ErrorCode)?'POSTMARK_'+data.ErrorCode:'POSTMARK_HTTP_'+response.status};
      if(typeof data.MessageID!=='string'||!data.MessageID.trim())return {email_status:'unknown',error_code:'POSTMARK_RESPONSE_UNCONFIRMED'};
      return {email_status:'accepted',provider_message_id:data.MessageID};
    }catch{return {email_status:'unknown',error_code:'POSTMARK_OUTCOME_UNKNOWN'};}
    finally{clearTimeout(timer);}
  };
}
export const sendLeadPostmark=createPostmarkSender();
