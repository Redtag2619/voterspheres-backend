import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import * as mail from '../services/postmarkLeadEmail.js';
const env={POSTMARK_SERVER_TOKEN:'private-server-token',POSTMARK_FROM_EMAIL:'info@voterspheres.org'};
const user={id:9,email:'operator@example.org',role:'platform_operator'};
const key='11111111-2222-4333-8444-555555555555',otherKey='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
function storage(){
 let lead={id:1,email:'Client@Example.org',full_name:'Client <name>',firm_name:'Client Organization',is_beta_approved:false,stage:'new',status:'new'},approvals=[],events=[];
 const calls=[];let rejectSave=false;
 async function query(sql,p=[]){
  const q=sql.replace(/\s+/g,' ').trim();calls.push({q,p});let rows=[];
  if(/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL|SELECT pg_advisory)/.test(q))return {rows};
  if(q.startsWith('SELECT * FROM enterprise_leads'))rows=lead&&p[0]===lead.id?[lead]:[];
  else if(q.startsWith('INSERT INTO beta_access_approvals')){approvals=[{id:1,email:p[0],access_type:'email',is_active:true}];}
  else if(q.startsWith('UPDATE enterprise_leads SET is_beta_approved')){lead={...lead,is_beta_approved:true,stage:lead.stage==='new'?'qualified':lead.stage,status:lead.status==='new'?'qualified':lead.status};rows=[lead];}
  else if(q.startsWith('SELECT * FROM enterprise_lead_email_events'))rows=events.filter(e=>e.actor_user_id===p[0]&&e.request_id===p[1]);
  else if(q.startsWith('SELECT id FROM enterprise_lead_email_events'))rows=events.filter(e=>e.lead_id===p[0]&&['pending','unknown'].includes(e.email_status));
  else if(q.startsWith('SELECT id FROM beta_access_approvals'))rows=approvals.filter(a=>a.email===p[0]&&a.is_active);
  else if(q.startsWith('UPDATE enterprise_leads SET has_pending_invite')){lead={...lead,has_pending_invite:true,invite_link:p[1]};rows=[lead];}
  else if(q.startsWith('INSERT INTO enterprise_lead_email_events')){const e={id:String(events.length+1),lead_id:p[0],actor_user_id:p[1],request_id:p[2],request_hash:p[3],purpose:p[4],recipient_email:p[5],subject:p[6],email_status:'pending'};events.push(e);rows=[e];}
  else if(q.startsWith('UPDATE enterprise_lead_email_events SET email_status=$1')){if(rejectSave)throw Error('Write failed');const e=events.find(e=>e.id===String(p[3]));Object.assign(e,{email_status:p[0],provider_message_id:p[1],error_code:p[2]});rows=[e];}
  else if(q.startsWith("UPDATE enterprise_lead_email_events SET email_status='unknown_reviewed'")){const e=events.find(e=>e.id===p[2]&&e.lead_id===p[3]&&e.email_status==='unknown');if(e){Object.assign(e,{email_status:'unknown_reviewed',review_note:p[1]});rows=[e];}}
  else if(q.startsWith('SELECT id,purpose,recipient_email'))rows=events.filter(e=>e.lead_id===p[0]).slice(-20).reverse();
  else throw Error('Unhandled query: '+q);
  return {rows:structuredClone(rows)};
 }
 const db={query,connect:async()=>{let snapshot;return {query:async(q,p)=>{if(q==='BEGIN')snapshot=structuredClone({lead,approvals,events});if(q==='ROLLBACK'){lead=snapshot.lead;approvals=snapshot.approvals;events=snapshot.events;}return query(q,p);},release(){}};}};
 return {db,calls,failSave(){rejectSave=true;},get lead(){return lead;},get approvals(){return approvals;},get events(){return events;}};
}
async function service(state,send,config=()=>{}){
 globalThis.__leadMailDeps={pool:state.db,...mail,sendLeadPostmark:send,postmarkConfig:config};
 const code=fs.readFileSync(new URL('../services/enterpriseLeadEmail.service.js',import.meta.url),'utf8').replace(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"];?/g,(full,names,path)=>path.startsWith('node:')?full:`const {${names}}=globalThis.__leadMailDeps;`);
 const m=await import('data:text/javascript;base64,'+Buffer.from(code+'\n//'+Math.random()).toString('base64'));
 return m.createEnterpriseLeadEmail({db:state.db,send,config,env:{FRONTEND_URL:'https://www.voterspheres.org'}});
}
test('Postmark adapter uses the fixed endpoint, sender and reply address; escapes content and exposes acceptance only',async()=>{
 let sent;const sender=mail.createPostmarkSender({env,fetchImpl:async(url,options)=>{sent={url,options};return {ok:true,status:200,json:async()=>({ErrorCode:0,MessageID:'provider-message-id'})};}});
 const r=await sender({to:'Client@Example.org',subject:'Invite',body:'Hello <script>&',signupUrl:'https://www.voterspheres.org/signup?email=a%40b.com',eventId:'9007199254740993'});
 assert.equal(r.email_status,'accepted');assert.equal(r.provider_message_id,'provider-message-id');assert(!('delivered' in r));assert.equal(sent.url,'https://api.postmarkapp.com/email');assert.equal(sent.options.redirect,'error');const body=JSON.parse(sent.options.body);assert.equal(body.From,'VoterSpheres <info@voterspheres.org>');assert.equal(body.ReplyTo,'info@voterspheres.org');assert.equal(body.To,'client@example.org');assert.equal(body.MessageStream,'outbound');assert.match(body.HtmlBody,/&lt;script&gt;&amp;/);assert.doesNotMatch(body.HtmlBody,/<script>/);assert.equal(body.Metadata.lead_email_event,'9007199254740993');assert(!JSON.stringify(r).includes(env.POSTMARK_SERVER_TOKEN));
});
test('configuration, header injection and unsafe links fail before a provider request',async()=>{
 let calls=0;const sender=mail.createPostmarkSender({env,fetchImpl:async()=>{calls++;}});
 for(const input of [{to:'a@example.org,b@example.org',subject:'Hi',body:'x'},{to:'a@example.org',subject:'Hi\r\nBcc: other',body:'x'},{to:'a@example.org',subject:'Hi',body:'x',signupUrl:'javascript:alert(1)'}])await assert.rejects(sender(input));
 assert.equal(calls,0);assert.throws(()=>mail.postmarkConfig({}));assert.throws(()=>mail.postmarkConfig({...env,POSTMARK_SERVER_TOKEN:'POSTMARK_API_TEST'}));assert.throws(()=>mail.postmarkConfig({...env,POSTMARK_FROM_EMAIL:'other@example.org'}));
});
test('provider rejection is failed; network/timeout, 5xx and unconfirmed success stay uncertain without automatic retries',async()=>{
 for(const [response,status] of [[{ok:false,status:422,json:async()=>({ErrorCode:400,Message:'private provider detail'})},'failed'],[{ok:false,status:503},'unknown'],[{ok:true,status:200,json:async()=>({ErrorCode:0})},'unknown']]){
  let calls=0;const sender=mail.createPostmarkSender({env,fetchImpl:async()=>{calls++;return response;}});const r=await sender({to:'a@example.org',subject:'Hi',body:'Text',eventId:1});assert.equal(r.email_status,status);assert.equal(calls,1);assert(!JSON.stringify(r).includes('private provider detail'));
 }
 let calls=0;const sender=mail.createPostmarkSender({env,fetchImpl:async()=>{calls++;throw Error('connection lost with secret');}});assert.equal((await sender({to:'a@example.org',subject:'Hi',body:'Text'})).email_status,'unknown');assert.equal(calls,1);
});
test('the provider request deadline aborts a hanging send once and retains an uncertain outcome',async()=>{
 let calls=0;const sender=mail.createPostmarkSender({env,timeoutMs:5,fetchImpl:async(_,options)=>{calls++;return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));}});
 const outcome=await sender({to:'a@example.org',subject:'Hi',body:'Text'});assert.equal(outcome.email_status,'unknown');assert.equal(calls,1);
});
test('only platform operators can approve, send, view history or resolve uncertainty',async()=>{
 const s=storage();let sends=0;const api=await service(s,async()=>{sends++;});const denied={id:9,role:'admin'};
 for(const action of [()=>api.approve(denied,1),()=>api.email(denied,1,{request_id:key}),()=>api.history(denied,1),()=>api.reviewUnknown(denied,1,1,'Checked')])await assert.rejects(action(),e=>e.statusCode===403);
 assert.equal(s.calls.length,0);assert.equal(sends,0);
});
test('approval writes only the exact email allowlist consumed by existing signup; no users, firm membership or domain approvals',async()=>{
 const s=storage(),api=await service(s,()=>{throw Error('No send expected');});await api.approve(user,1);assert.equal(s.lead.is_beta_approved,true);assert.equal(s.lead.stage,'qualified');assert.equal(s.approvals[0].email,'client@example.org');assert.equal(s.approvals[0].access_type,'email');assert(s.calls.some(c=>c.q.includes("VALUES($1,NULL,'email',true")));assert(!s.calls.some(c=>/INSERT INTO (users|firms|firm_user_invites)|UPDATE users/.test(c.q)));
});
test('inviting an unapproved lead fails closed and leaves no attempt or send',async()=>{
 const s=storage();let sends=0;const api=await service(s,async()=>{sends++;});await assert.rejects(api.email(user,1,{request_id:key}),e=>e.code==='APPROVAL_REQUIRED');assert.equal(s.events.length,0);assert.equal(sends,0);assert(!s.lead.has_pending_invite);
});
test('approve + invite reserves a durable attempt before sending and uses the stored recipient and a functional signup URL',async()=>{
 const s=storage();let input;const api=await service(s,async data=>{input=data;assert.equal(s.events[0].email_status,'pending');assert(s.calls.some(c=>c.q==='COMMIT'));return {email_status:'accepted',provider_message_id:'message-1'};});
 const r=await api.email(user,1,{request_id:key,to:'attacker@example.net'},true);assert.equal(input.to,'client@example.org');assert.equal(r.email_sent,true);assert.equal(r.email_status,'accepted');assert.match(r.message,/Inbox delivery is not yet confirmed/);const link=new URL(s.lead.invite_link);assert.equal(link.pathname,'/signup');assert.equal(link.searchParams.get('email'),'client@example.org');assert.equal(link.searchParams.get('firm_name'),'Client Organization');assert.equal(link.searchParams.has('invite'),false);assert.equal(s.events.length,1);
});
test('same request retries return the saved outcome without another email; changed content with a reused key is rejected',async()=>{
 const s=storage();let sends=0;const api=await service(s,async()=>{sends++;return {email_status:'accepted',provider_message_id:'m'};});const input={request_id:key,purpose:'follow_up',subject:'Demo',body:'Hello'};const a=await api.email(user,1,input),b=await api.email(user,1,input);assert.equal(a.email_event_id,b.email_event_id);assert.equal(sends,1);await assert.rejects(api.email(user,1,{...input,body:'Different'}),e=>e.code==='REQUEST_CHANGED');assert.equal(sends,1);
});
test('provider failure preserves explicit approval but is never reported as accepted',async()=>{
 const s=storage(),api=await service(s,async()=>({email_status:'failed',error_code:'POSTMARK_400'}));const r=await api.email(user,1,{request_id:key},true);assert.equal(r.email_sent,false);assert.equal(r.email_status,'failed');assert.equal(s.lead.is_beta_approved,true);assert.equal(s.events[0].error_code,'POSTMARK_400');
});
test('uncertain outcomes block new sends until an operator records a Postmark review; review does not claim delivery',async()=>{
 const s=storage();let sends=0;const api=await service(s,async()=>{sends++;return {email_status:'unknown',error_code:'POSTMARK_OUTCOME_UNKNOWN'};});const input={request_id:key,purpose:'follow_up',subject:'Demo',body:'Hello'};
 await api.email(user,1,input);await assert.rejects(api.email(user,1,{...input,request_id:otherKey}),e=>e.code==='EMAIL_OUTCOME_UNCONFIRMED');assert.equal(sends,1);await api.reviewUnknown(user,1,'1','Checked Postmark Activity; recipient did not receive it.');assert.equal(s.events[0].email_status,'unknown_reviewed');assert.equal((await api.email(user,1,input)).email_sent,false);assert.equal(sends,1);await api.email(user,1,{...input,request_id:otherKey});assert.equal(sends,2);
});
test('configuration failure occurs before approval or reservation; a post-send DB failure does not cause a resend',async()=>{
 const s=storage();let sends=0;const blocked=await service(s,async()=>{sends++;},()=>{throw mail.mailError(503,'NOT_CONFIGURED','Missing token');});await assert.rejects(blocked.email(user,1,{request_id:key},true));assert.equal(s.calls.length,0);assert.equal(sends,0);
 const api=await service(s,async()=>{sends++;s.failSave();return {email_status:'accepted',provider_message_id:'m'};});await assert.rejects(api.email(user,1,{request_id:key},true),e=>e.code==='EMAIL_RESULT_NOT_SAVED');assert.equal(s.events[0].email_status,'pending');await api.email(user,1,{request_id:key},true);assert.equal(sends,1);
});
test('malformed IDs, missing leads and oversized follow-up messages cannot send',async()=>{
 const s=storage();let sends=0;const api=await service(s,async()=>{sends++;});for(const action of [()=>api.email(user,'1 OR true',{request_id:key}),()=>api.email(user,2,{request_id:key}),()=>api.email(user,1,{request_id:'bad'}),()=>api.email(user,1,{request_id:key,purpose:'follow_up',subject:'Hi',body:'x'.repeat(20001)})])await assert.rejects(action());assert.equal(sends,0);assert.equal(s.events.length,0);
});
test('active routes are behind existing platform authorization; migration and source have no membership grants or provider calls on page reads',()=>{
 const routes=fs.readFileSync(new URL('../routes/enterpriseLeads.routes.js',import.meta.url),'utf8');const guard=routes.indexOf('router.use("/admin", requireAuth, requirePlatformOperator)');assert(guard>=0);assert(routes.indexOf("router.post('/admin/:id/email'")>guard);assert(!routes.includes('signup?invite=enterprise-'));
 const schema=fs.readFileSync(new URL('../db/migrations/20261213_postmark_lead_email.sql',import.meta.url),'utf8');assert.doesNotMatch(schema,/INSERT INTO users|UPDATE users|DELETE FROM/);assert.match(schema,/UNIQUE\(actor_user_id,request_id\)/);
});
