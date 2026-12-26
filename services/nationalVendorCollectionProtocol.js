import {createFecHttpClient} from './fecHttpClient.js';
import {parseFecMoneyJson} from './fecMoneyProtocol.js';
import {classifyFecPeriodResponse} from './fecPeriodAvailability.js';
export const NATIONAL_VENDOR_POLICY='Bounded national Schedule B archival collection only. Existing checkpoint storage and global FEC lock reused. No consultant creation, firm linkage, deletions, scores, financial totals, snapshot publication or cron changes. Partial progress is not complete coverage.';
export const fail=code=>Object.assign(new Error(code),{code});
export function nationalVendorOptions(args){
 const out={cycles:[2026,2028,2030],requests:8,pages:2,mode:'preview',plan:null,output:null};const seen=new Set();
 for(const arg of args){
  if(arg==='--apply'||arg==='--check-storage'){if(out.mode!=='preview')throw fail('CONFLICTING_VENDOR_MODES');out.mode=arg==='--apply'?'apply':'check-storage';continue;}
  const m=/^--(cycles|requests|pages|plan|output)=(.+)$/.exec(arg);if(!m||seen.has(m[1]))throw fail('INVALID_VENDOR_COLLECTION_ARGUMENT');seen.add(m[1]);
  if(m[1]==='cycles'){const parts=m[2].split(',');if(parts.some(p=>!/^\d{4}$/.test(p)))throw fail('INVALID_VENDOR_COLLECTION_CYCLES');out.cycles=[...new Set(parts.map(Number))].sort((a,b)=>a-b);}
  else if(['requests','pages'].includes(m[1]))out[m[1]]=Number(m[2]);else out[m[1]]=m[2];
 }
 if(!out.cycles.length||out.cycles.length>8||out.cycles.some(n=>!Number.isInteger(n)||n<2026||n>2200||n%2))throw fail('INVALID_VENDOR_COLLECTION_CYCLES');
 if(!Number.isInteger(out.requests)||out.requests<1||out.requests>40||!Number.isInteger(out.pages)||out.pages<1||out.pages>20)throw fail('INVALID_VENDOR_COLLECTION_BUDGET');
 if(out.mode==='apply'&&!/^[a-f0-9]{64}$/.test(out.plan||''))throw fail('REVIEWED_VENDOR_PLAN_REQUIRED');
 if(out.plan&&out.mode!=='apply')throw fail('PLAN_ONLY_VALID_WITH_APPLY');
 return out;
}
export function fairVendorCycleOrder(cycles,states){
 const stamp=cycle=>{const value=states.find(s=>Number(s.cycle)===cycle)?.last_progress;return Number.isFinite(Date.parse(value))?Date.parse(value):0;};
 return [...cycles].sort((a,b)=>stamp(a)-stamp(b)||a-b);
}
function validateNationalEndpoint(url){
 let u;try{u=new URL(url);}catch{throw fail('INVALID_NATIONAL_VENDOR_ENDPOINT');}
 if(u.origin!=='https://api.open.fec.gov'||u.pathname!=='/v1/schedules/schedule_b/'||u.username||u.password||u.hash||!u.searchParams.has('two_year_transaction_period')||u.searchParams.has('committee_id')||u.searchParams.has('recipient_name'))throw fail('INVALID_NATIONAL_VENDOR_ENDPOINT');
 return u.toString();
}
export function createNationalVendorRequest({requests,fetchImpl=globalThis.fetch,sleep,now,random,intervalMs=4000}={}){
 if(!Number.isInteger(requests)||requests<1||requests>40)throw fail('INVALID_VENDOR_REQUEST_BUDGET');
 let used=0,tail=Promise.resolve();
 // Up to four attempts per page, inside the original execution-wide ceiling.
 // Base retry waits of 4/8/16s add up to 1s jitter; Retry-After can extend them up to 60s.
 const http=createFecHttpClient({intervalMs:Math.max(4000,intervalMs),timeoutMs:30000,retries:3,maxDelayMs:60000,retryBaseMs:4000,retryJitterMs:1000,
  hasRetryBudget:()=>used<requests,...(sleep?{sleep}:{}),...(now?{now}:{}),...(random?{random}:{}),classifyErrorResponse:classifyFecPeriodResponse,
  decodeResponse:async response=>{
   const reader=response.body?.getReader();if(!reader)throw fail('FEC_BODY_UNREADABLE');let bytes=0;const chunks=[];
   try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>4*1024*1024)throw fail('FEC_BODY_TOO_LARGE');chunks.push(value);}}
   finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
   return parseFecMoneyJson(Buffer.concat(chunks).toString('utf8'));
  },fetchImpl:async(url,opts)=>{
   // Defense in depth. The outer queue makes the precheck and all attempts serial.
   // The retry budget callback prevents reaching this guard on a retry.
   if(used>=requests)throw fail('VENDOR_REQUEST_BUDGET_EXHAUSTED');
   used++;
   return fetchImpl(url,{...opts,redirect:'error'});
  }});
 return {used:()=>used,remaining:()=>requests-used,request: url=>{
  const next=tail.then(()=>{
   if(used>=requests)throw fail('VENDOR_REQUEST_BUDGET_EXHAUSTED');
   return http(validateNationalEndpoint(url));
  });
  tail=next.catch(()=>{});
  return next;
 }};
}
