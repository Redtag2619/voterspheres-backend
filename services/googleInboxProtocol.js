import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto';
export const MAILBOX='info@voterspheres.org';
export const SCOPES=['https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/gmail.send'];
export function fail(status,code,message){return Object.assign(new Error(message),{statusCode:status,code});}
export function operator(user){if(!['platform_admin','platform_operator','super_admin'].includes(String(user?.role).toLowerCase())||!Number.isSafeInteger(Number(user?.id))||Number(user.id)<1)throw fail(403,'PLATFORM_ACCESS_REQUIRED','Platform operator access required.');return Number(user.id);}
export const digest=v=>createHash('sha256').update(v).digest('hex');
export function config(env=process.env){
 const clientId=env.GOOGLE_INBOX_CLIENT_ID,clientSecret=env.GOOGLE_INBOX_CLIENT_SECRET,keyText=env.GOOGLE_INBOX_ENCRYPTION_KEY;
 if(!clientId||!clientSecret||!keyText)throw fail(503,'GOOGLE_INBOX_NOT_CONFIGURED','Configure the Google inbox credentials on the backend.');
 if(!/^[a-f0-9]{64}$/i.test(keyText))throw fail(503,'GOOGLE_INBOX_KEY_INVALID','Google inbox encryption key must be 64 hexadecimal characters.');
 const frontend=new URL(env.FRONTEND_URL||'https://www.voterspheres.org');
 if(frontend.protocol!=='https:'||frontend.username||frontend.password)throw fail(503,'GOOGLE_INBOX_URL_INVALID','FRONTEND_URL must use HTTPS without credentials.');
 return {clientId,clientSecret,key:Buffer.from(keyText,'hex'),redirectUri:new URL('/admin/enterprise-leads',frontend).href};
}
export function seal(text,key){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv);const bytes=Buffer.concat([c.update(text,'utf8'),c.final()]);return Buffer.concat([iv,c.getAuthTag(),bytes]).toString('base64url');}
export function unseal(text,key){try{const b=Buffer.from(text,'base64url'),d=createDecipheriv('aes-256-gcm',key,b.subarray(0,12));d.setAuthTag(b.subarray(12,28));return Buffer.concat([d.update(b.subarray(28)),d.final()]).toString('utf8');}catch{throw fail(503,'GOOGLE_INBOX_CREDENTIALS_UNREADABLE','Inbox credentials could not be decrypted. Restore the original encryption key or reconnect the mailbox.');}}
export function gmailId(v){if(!/^[a-zA-Z0-9_-]{1,128}$/.test(String(v)))throw fail(400,'INVALID_GMAIL_ID','Invalid conversation ID.');return String(v);}
export function emailAddress(value){const text=String(value||'').trim();if(/[\r\n]/.test(text))return null;const match=text.match(/^(?:[^<>]*<)?([^<>\s,@;]+@[^<>\s,@;]+\.[^<>\s,@;]+)>?$/);return match&&/^[A-Z0-9._%+'-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(match[1])?match[1].toLowerCase():null;}
export const header=(payload,name)=>String((payload?.headers||[]).find(x=>String(x.name).toLowerCase()===name.toLowerCase())?.value||'').slice(0,2000);
function plainParts(part,depth=0){if(depth>20)return [];if(part?.filename)return [];let out=[];if(part?.mimeType==='text/plain'&&part.body?.data){out.push(Buffer.from(part.body.data,'base64url').toString('utf8').slice(0,100000));}for(const child of (part?.parts||[]).slice(0,100))out.push(...plainParts(child,depth+1));return out;}
function attachmentNames(part,depth=0){if(depth>20)return [];return [...(part?.filename?[String(part.filename).slice(0,255)]:[]),...(part?.parts||[]).slice(0,100).flatMap(p=>attachmentNames(p,depth+1))];}
export function messageView(m){const p=m.payload||{},text=plainParts(p).join('\n').slice(0,100000);return {id:gmailId(m.id),thread_id:gmailId(m.threadId),from:header(p,'From'),to:header(p,'To'),subject:header(p,'Subject'),date:header(p,'Date'),timestamp:Number(m.internalDate)||0,unread:(m.labelIds||[]).includes('UNREAD'),sent:(m.labelIds||[]).includes('SENT'),text,plain_text_available:!!text,snippet:String(m.snippet||'').slice(0,1000),attachments:attachmentNames(p).slice(0,100)};}
export function replyData(thread,body){
 if(typeof body!=='string'||!body.trim()||body.length>20000)throw fail(400,'INVALID_REPLY','Enter a reply of up to 20,000 characters.');
 const incoming=[...(thread.messages||[])].reverse().find(m=>emailAddress(header(m.payload,'From'))&&emailAddress(header(m.payload,'From'))!==MAILBOX);
 if(!incoming)throw fail(409,'NO_REPLY_RECIPIENT','No external sender is available in this conversation.');
 // Always reply to the actual sender. Arbitrary browser recipients and Reply-To redirects are not accepted.
 const to=emailAddress(header(incoming.payload,'From')),subject=header(incoming.payload,'Subject').replace(/[\r\n]/g,' ');
 const messageId=header(incoming.payload,'Message-ID');
 if(!/^<[^<>\s\r\n]{1,500}>$/.test(messageId))throw fail(409,'MISSING_REPLY_REFERENCE','The message lacks a safe Message-ID. Open it in Gmail to reply.');
 const references=header(incoming.payload,'References').split(/\s+/).filter(v=>/^<[^<>\s]{1,500}>$/.test(v)).slice(-15);
 const title=/^re:/i.test(subject)?subject:'Re: '+subject;
 const raw=['From: VoterSpheres <'+MAILBOX+'>','To: '+to,'Subject: =?UTF-8?B?'+Buffer.from(title).toString('base64')+'?=','In-Reply-To: '+messageId,'References: '+[...references,messageId].join(' '),'MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',''+Buffer.from(body).toString('base64').match(/.{1,76}/g).join('\r\n')].join('\r\n');
 return {to,source_id:gmailId(incoming.id),subject:title,raw:Buffer.from(raw).toString('base64url'),threadId:gmailId(thread.id)};
}
export function createGoogleTransport({fetchImpl=globalThis.fetch,timeoutMs=12000}={}){
 return async function request(url,{token,form,json,method='GET'}={}){
  const u=new URL(url);if(u.protocol!=='https:'||!['oauth2.googleapis.com','gmail.googleapis.com'].includes(u.hostname))throw fail(500,'UNSAFE_GOOGLE_URL','Invalid Google endpoint.');
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{const response=await fetchImpl(url,{method,redirect:'error',signal:controller.signal,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(form?{'Content-Type':'application/x-www-form-urlencoded'}:{}),...(json?{'Content-Type':'application/json'}:{})},body:form?new URLSearchParams(form).toString():json?JSON.stringify(json):undefined});
   const max=4*1024*1024;let size=0;const pieces=[];if(response.body){for await(const chunk of response.body){size+=chunk.length;if(size>max){controller.abort();throw fail(502,'GOOGLE_RESPONSE_TOO_LARGE','This conversation is too large. Open it in Gmail.');}pieces.push(Buffer.from(chunk));}}const data=JSON.parse(Buffer.concat(pieces).toString()||'{}');
   if(!response.ok)throw fail(response.status===401?409:502,'GOOGLE_REQUEST_FAILED',response.status===401?'Google authorization expired. Reconnect the mailbox.':'Google could not complete the request. Check the connection and try again.');return data;
  }catch(e){if(e.statusCode)throw e;throw fail(502,'GOOGLE_REQUEST_UNCERTAIN','Google did not return a confirmed result. Refresh before retrying; do not resend an uncertain reply.');}finally{clearTimeout(timer);}
 };
}
