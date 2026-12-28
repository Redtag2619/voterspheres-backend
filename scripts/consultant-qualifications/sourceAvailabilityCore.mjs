// CM.5.2 bounded transport checks for pinned public sources. No body inspection,
// authentication, cookies, filesystem writes, sockets to private IPs or automatic approvals.
import https from 'node:https';
import net from 'node:net';
import {execFile} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import {createHash} from 'node:crypto';

export const LIMITS=Object.freeze({
 evidencePerDay:21, exceptionsPerDay:1, maximumTargets:22,
 attemptsPerTarget:3, maximumAttempts:66, maximumRedirects:2,
 attemptTimeoutMs:5000, targetTimeoutMs:12000, runTimeoutMs:150000,
 minimumHttpGapMs:750, dnsTimeoutMs:2500, maximumHeaderBytes:16384
});
const DAY=86400000, ANCHOR='2026-12-27';
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const dayOK=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
const stable=x=>Array.isArray(x)?x.map(stable):x!==null&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
export const digest=x=>createHash('sha256').update(JSON.stringify(stable(x))).digest('hex');
const fail=code=>{throw Object.assign(Error(code),{code});};
const check=(yes,code)=>{if(!yes)fail(code);};
const normalizedHost=h=>h.toLowerCase().replace(/^www\./,'');

// Only canonical, credential-free HTTPS URLs. No arbitrary port, IP literal,
// private-style hostname, query or fragment, including empty delimiters.
export function safeSourceUrl(raw){
 check(typeof raw==='string'&&raw.length<=2048&&raw===raw.trim()&&!/[\x00-\x20\x7f\\?#]/.test(raw),'URL_POLICY_BLOCKED');
 let u;try{u=new URL(raw);}catch{fail('URL_POLICY_BLOCKED');}
 const h=u.hostname;
 check(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&u.href===raw&&
  h.length<=253&&!net.isIP(h.replace(/^\[|\]$/g,''))&&h.includes('.')&&!h.endsWith('.')&&
  h.split('.').every(x=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(x))&&
  !/\.(localhost|local|internal|test|invalid|example|onion|lan|home|corp|private|arpa)$/i.test(h)&&
  !/^(?:www\.)?example\.(com|net|org)$/i.test(h),'URL_POLICY_BLOCKED');
 return u;
}
export function redirectUrl(current,location,original){
 check(typeof location==='string'&&location.length>0&&location.length<=2048&&location===location.trim()&&
  !/[\x00-\x20\x7f\\?#]/.test(location),'REDIRECT_POLICY_BLOCKED');
 let u;try{u=safeSourceUrl(new URL(location,current).href);}catch{fail('REDIRECT_POLICY_BLOCKED');}
 check(normalizedHost(u.hostname)===normalizedHost(safeSourceUrl(original).hostname),'CROSS_HOST_REDIRECT_BLOCKED');
 return u.href;
}

// Conservative IPv4-only egress. IPv6-only sources are inconclusive (not missing).
// Reject local, multicast, documentation, benchmark, reserved and special service
// ranges, including carrier NAT and common cloud platform virtual addresses.
export function isPublicIPv4(ip){
 if(typeof ip!=='string'||net.isIP(ip)!==4)return false;
 const [a,b,c,d]=ip.split('.').map(Number);
 return !(a===0||a===10||a===127||a>=224||(a===100&&b>=64&&b<=127)||
  (a===169&&b===254)||(a===172&&b>=16&&b<=31)||
  (a===192&&((b===0&&(c===0||c===2))||(b===88&&c===99)||b===168||(b===31&&c===196)||(b===52&&c===193)||(b===175&&c===48)))||
  (a===198&&(b===18||b===19||(b===51&&c===100)))||
  (a===203&&b===0&&c===113)||(a===168&&b===63&&c===129&&d===16));
}
export function pinIPv4(addresses){
 check(Array.isArray(addresses)&&addresses.length>0&&addresses.length<=64,'DNS_NO_USABLE_IPV4');
 check(addresses.every(isPublicIPv4),'DNS_ADDRESS_POLICY_BLOCKED');
 // Deterministic selection; no fall-back to unvalidated addresses.
 return [...new Set(addresses)].sort(cmp)[0];
}

export function makePlan({manifest,registry,asOf,mode='daily'}){
 check(dayOK(asOf)&&Date.parse(asOf)>=Date.parse(ANCHOR),'INVALID_MONITOR_DATE');
 check(mode==='daily'||mode==='exceptions_only','INVALID_MONITOR_SCOPE');
 const groups=new Map();
 for(const r of manifest.records){
  const c=r.claim,url=safeSourceUrl(c.source_url).href;
  let entry=groups.get(url);
  if(!entry){entry={source_url:url,source_group:'approved_evidence',claim_ids:[],directory_keys:new Set()};groups.set(url,entry);}
  entry.claim_ids.push(r.id);entry.directory_keys.add(c.directory_key);
 }
 const approved=[...groups.values()].map(g=>({...g,claim_ids:g.claim_ids.sort(cmp),directory_keys:[...g.directory_keys].sort(cmp)})).sort((a,b)=>cmp(a.source_url,b.source_url));
 const exceptions=registry.exceptions.map(r=>{
  const u=safeSourceUrl(r.source_url);
  check('directory:web:'+normalizedHost(u.hostname)===r.directory_key,'EXCEPTION_SOURCE_IDENTITY_MISMATCH');
  check(!groups.has(u.href),'EXCEPTION_OVERLAPS_APPROVED_SOURCE');
  return {source_url:u.href,source_group:'withheld_exception',claim_ids:[],directory_keys:[r.directory_key],next_review_requirement:r.next_review_requirement};
 }).sort((a,b)=>cmp(a.directory_keys[0],b.directory_keys[0]));
 check(new Set(exceptions.map(x=>x.source_url)).size===exceptions.length,'DUPLICATE_EXCEPTION_SOURCE');
 check(approved.length===319&&exceptions.length===5&&manifest.records.length===736,'SOURCE_URL_BASELINE_COUNT_MISMATCH');
 const day=(Date.parse(asOf)-Date.parse(ANCHOR))/DAY,slices=Math.ceil(approved.length/LIMITS.evidencePerDay);
 const evidenceSlice=day%slices,exceptionSlice=exceptions.length?day%exceptions.length:null;
 const targets=mode==='daily'?[...approved.slice(evidenceSlice*LIMITS.evidencePerDay,(evidenceSlice+1)*LIMITS.evidencePerDay),...(exceptionSlice===null?[]:[exceptions[exceptionSlice]])]:exceptions;
 check(targets.length<=LIMITS.maximumTargets,'TARGET_LIMIT_EXCEEDED');
 const plan={as_of_utc:asOf,scope:mode,manifest_sha256:manifest.content_sha256,exception_registry_content_sha256:digest(registry),rotation_anchor_utc:ANCHOR,approved_evidence_rotation_days:slices,
  exception_rotation_days:exceptions.length,approved_slice:mode==='daily'?evidenceSlice+1:null,exception_slice:mode==='daily'&&exceptionSlice!==null?exceptionSlice+1:null,
  approved_source_urls:approved.length,exception_source_urls:exceptions.length,total_source_urls:approved.length+exceptions.length,
  manifest_claims:manifest.records.length,selected_approved_sources:targets.filter(x=>x.source_group==='approved_evidence').length,
  selected_exception_sources:targets.filter(x=>x.source_group==='withheld_exception').length,
  selected_targets:targets.length,selected_linked_claims:targets.reduce((n,t)=>n+t.claim_ids.length,0),targets};
 return {...plan,plan_sha256:digest(plan)};
}

// R2: use the operating system's configured resolver (getaddrinfo through
// dns.lookup), not the direct c-ares DNS client. A normal dns.lookup promise
// cannot cancel an in-flight OS lookup. Isolate it in a short-lived Node child
// with a fixed program, bounded output, no shell and a hard process timeout.
// No public DNS override, alternate DNS service, proxy, or extra network retry.
const LOOKUP_SCRIPT = `
import {lookup} from 'node:dns/promises';
try {
 const rows=await lookup(process.argv[1],{family:4,all:true,order:'verbatim'});
 const addresses=rows.map(row=>row.address);
 process.stdout.write(JSON.stringify({ok:true,addresses}));
} catch(e) {
 const code=typeof e?.code==='string'&&/^[A-Z0-9_]{1,48}$/.test(e.code)?e.code:'DNS_LOOKUP_FAILED';
 process.stdout.write(JSON.stringify({ok:false,code}));
}
`;
const DNS_CODES=new Set([
 'ENODATA','ENOTFOUND','ENONAME','EAI_NONAME','EAI_NODATA','EAI_AGAIN','EAI_FAIL','EAI_MEMORY',
 'ECONNREFUSED','ESERVFAIL','ETIMEOUT','ETIMEDOUT','ECANCELLED','DNS_TIMEOUT','DNS_LOOKUP_FAILED',
 'DNS_NO_USABLE_IPV4','DNS_ADDRESS_POLICY_BLOCKED','DNS_RESOLVER_PROCESS_ERROR','DNS_RESOLVER_RESPONSE_INVALID',
 'DNS_HOST_POLICY_BLOCKED'
]);
const dnsCode=code=>DNS_CODES.has(code)?code:'DNS_LOOKUP_FAILED';
function childEnvironment(){
 // Keep system/locale settings necessary to launch the native runtime. Do not
 // inherit provider credentials, NODE_OPTIONS, coverage/warning output variables
 // or instructions that could load extra scripts into this helper process.
 const allowed=new Set(['SYSTEMROOT','WINDIR','PATH','PATHEXT','TEMP','TMP','TMPDIR','LANG','RES_OPTIONS','LOCALDOMAIN']);
 return Object.fromEntries(Object.entries(process.env).filter(([k])=>allowed.has(k.toUpperCase())||/^LC_[A-Z]+$/i.test(k)));
}
const dnsError=code=>Object.assign(Error(code),{code});
export async function resolvePublicA(host,timeoutMs,exec=execFile){
 let u;
 try{u=safeSourceUrl('https://'+host+'/');}catch{throw dnsError('DNS_HOST_POLICY_BLOCKED');}
 check(u.hostname===host,'DNS_HOST_POLICY_BLOCKED');
 check(Number.isFinite(timeoutMs)&&timeoutMs>0,'DNS_TIMEOUT');
 const duration=Math.max(1,Math.floor(Math.min(LIMITS.dnsTimeoutMs,timeoutMs)));
 return new Promise((resolve,reject)=>{
  try{
   exec(process.execPath,['--input-type=module','-e',LOOKUP_SCRIPT,'--',host],{
    shell:false,windowsHide:true,encoding:'utf8',timeout:duration,killSignal:'SIGKILL',
    maxBuffer:8192,env:childEnvironment()
   },(err,stdout)=>{
    if(err){
     if(err.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'){reject(dnsError('DNS_RESOLVER_RESPONSE_INVALID'));return;}
     if(err.killed===true||err.signal==='SIGKILL'||err.code==='ETIMEDOUT'){reject(dnsError('DNS_TIMEOUT'));return;}
     reject(dnsError('DNS_RESOLVER_PROCESS_ERROR'));return;
    }
    if(typeof stdout!=='string'||Buffer.byteLength(stdout,'utf8')>8192){reject(dnsError('DNS_RESOLVER_RESPONSE_INVALID'));return;}
    let result;
    try{result=JSON.parse(stdout);}catch{reject(dnsError('DNS_RESOLVER_RESPONSE_INVALID'));return;}
    if(result?.ok===false&&Object.keys(result).length===2&&typeof result.code==='string'){
     reject(dnsError(dnsCode(result.code)));return;
    }
    if(result?.ok!==true||Object.keys(result).length!==2||!Array.isArray(result.addresses)||
       !result.addresses.every(a=>typeof a==='string'&&net.isIP(a)===4)){
     reject(dnsError('DNS_RESOLVER_RESPONSE_INVALID'));return;
    }
    // The parent still validates the entire answer (including mixed private &
    // public addresses), chooses exactly one public IP and pins the TLS socket.
    resolve(result.addresses);
   });
  }catch{reject(dnsError('DNS_RESOLVER_PROCESS_ERROR'));}
 });
}

// The custom lookup supplies exactly the validated address. Hostname/SNI and
// certificate checking remain bound to the HTTPS origin; no implicit proxy or agent.
export function requestHeaders({url,ip,method,timeoutMs},requestFn=https.request){
 const u=safeSourceUrl(url);
 check(isPublicIPv4(ip)&&['HEAD','GET'].includes(method)&&Number.isFinite(timeoutMs)&&timeoutMs>0,'TRANSPORT_POLICY_BLOCKED');
 return new Promise((resolve,reject)=>{
  let req,timer,done=false;
  const settle=(err,value)=>{if(done)return;done=true;clearTimeout(timer);err?reject(err):resolve(value);};
  const options={protocol:'https:',hostname:u.hostname,port:443,path:u.pathname,method,agent:false,
   family:4,autoSelectFamily:false,servername:u.hostname,rejectUnauthorized:true,insecureHTTPParser:false,
   maxHeaderSize:LIMITS.maximumHeaderBytes,headers:{'User-Agent':'VoterSpheres-Qualification-Source-Monitor/1.0',
    Accept:'text/html, application/pdf, */*;q=0.1',Connection:'close',...(method==='GET'?{Range:'bytes=0-0'}:{})},
   lookup:(host,opts,callback)=>{
    if(host!==u.hostname){callback(Object.assign(Error('Lookup host mismatch'),{code:'LOOKUP_HOST_MISMATCH'}));return;}
    if(opts?.all)callback(null,[{address:ip,family:4}]);else callback(null,ip,4);
   }};
  try{
   req=requestFn(options,res=>{
    // Inspect only status and the redirect header. Never retain content, cookies
    // or response headers other than Location; terminate immediately.
    res.on('error',()=>{});
    const result={status:res.statusCode,location:res.headers.location};
    settle(null,result);
    res.destroy();
   });
   req.on('error',err=>settle(err));
   timer=setTimeout(()=>{const e=Object.assign(Error('Header timeout'),{code:'HEADER_TIMEOUT'});settle(e);req.destroy();},Math.max(1,timeoutMs));
   req.end();
  }catch(e){settle(e);req?.destroy();}
 });
}
const sleepDefault=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const REDIRECTS=new Set([301,302,303,307,308]);
const tlsCode=code=>typeof code==='string'&&(/^(?:ERR_TLS|CERT_|UNABLE_TO_|DEPTH_ZERO_|SELF_SIGNED_|ERR_SSL)/.test(code)||code==='EPROTO');
function classifyHttp(s,method,redirects){
 if(s>=200&&s<=299)return redirects?'redirect_reachable_unreviewed':'http_reachable_unreviewed';
 if(s===404||s===410)return 'http_not_found';
 if([401,403,407,451].includes(s))return 'http_access_restricted';
 if(s===429)return 'http_rate_limited';
 if((s===405||s===501)&&method==='GET')return 'http_method_unsupported';
 if(s>=500&&s<=599)return 'http_temporary_failure';
 if(s>=300&&s<=399)return 'redirect_unresolved';
 return 'http_indeterminate';
}
const directState='http_reachable_unreviewed';
const completeResult=(target,status,fields={})=>({
 source_url:target.source_url,source_group:target.source_group,directory_keys:target.directory_keys,
 linked_claim_count:target.claim_ids.length,status,attempts:0,dns_queries:0,http_requests:0,redirects_followed:0,
 last_http_status:null,final_method:null,dns_error_code:null,source_content_reviewed:false,
 ...(target.source_group==='withheld_exception'?{exception_status:'withheld_source_exception',next_review_requirement:target.next_review_requirement}:{}),...fields
});

// Dependencies are injectable for isolated transport tests only; CLI exposes no
// hostname, date, budget or transport overrides.
export async function checkPlan(plan,{resolveA=resolvePublicA,send=requestHeaders,clock=()=>performance.now(),sleep=sleepDefault}={}){
 check(plan.targets.length===plan.selected_targets&&plan.targets.length<=LIMITS.maximumTargets,'TARGET_LIMIT_EXCEEDED');
 const start=clock(),deadline=start+LIMITS.runTimeoutMs,counters={attempts:0,dns_queries:0,http_requests:0},results=[];
 let lastHttp=-Infinity;const cooldown=new Set();
 async function checkTarget(t){
  const begin=clock(),targetDeadline=Math.min(deadline,begin+LIMITS.targetTimeoutMs);
  const used={attempts:0,dns_queries:0,http_requests:0,redirects_followed:0,last_http_status:null,final_method:null,dns_error_code:null};
  const done=status=>completeResult(t,status,used);
  const original=safeSourceUrl(t.source_url),host=normalizedHost(original.hostname);
  if(clock()>=deadline||counters.attempts>=LIMITS.maximumAttempts)return done('not_attempted_run_budget');
  if(cooldown.has(host))return done('not_attempted_host_cooldown');
  let current=t.source_url,method='HEAD',fallback=false;
  const visited=new Set([current]);
  while(used.attempts<LIMITS.attemptsPerTarget){
   if(clock()>=deadline||counters.attempts>=LIMITS.maximumAttempts)return done('not_completed_run_budget');
   if(clock()>=targetDeadline)return done('target_timeout');
   const wait=Math.max(0,lastHttp+LIMITS.minimumHttpGapMs-clock());
   if(wait>0){
    if(clock()+wait>=targetDeadline)return done(clock()+wait>=deadline?'not_completed_run_budget':'target_timeout');
    await sleep(wait);
   }
   const attemptDeadline=Math.min(targetDeadline,clock()+LIMITS.attemptTimeoutMs);
   if(clock()>=attemptDeadline)return done('target_timeout');
   const u=safeSourceUrl(current);
   used.attempts++;counters.attempts++;used.dns_queries++;counters.dns_queries++;
   let ip;
   try{ip=pinIPv4(await resolveA(u.hostname,Math.min(LIMITS.dnsTimeoutMs,attemptDeadline-clock())));}
   catch(e){
    const code=dnsCode(e?.code);used.dns_error_code=code;
    if(code==='DNS_ADDRESS_POLICY_BLOCKED'||code==='DNS_HOST_POLICY_BLOCKED')return done('dns_address_policy_blocked');
    if(['DNS_NO_USABLE_IPV4','ENODATA','ENOTFOUND','ENONAME','EAI_NONAME','EAI_NODATA'].includes(code))return done('dns_no_usable_ipv4');
    if(['DNS_TIMEOUT','ETIMEOUT','ETIMEDOUT','ECANCELLED'].includes(code))return done('dns_timeout');
    if(code==='ECONNREFUSED')return done('dns_resolver_unavailable');
    if(code==='EAI_AGAIN')return done('dns_lookup_temporary_failure');
    if(['DNS_RESOLVER_PROCESS_ERROR','DNS_RESOLVER_RESPONSE_INVALID'].includes(code))return done('dns_resolver_process_failure');
    return done('dns_indeterminate');
   }
   if(clock()>=attemptDeadline)return done('target_timeout');
   used.http_requests++;counters.http_requests++;lastHttp=clock();used.final_method=method;
   let r;
   try{r=await send({url:current,ip,method,timeoutMs:attemptDeadline-clock()});}
   catch(e){
    if(['HEADER_TIMEOUT','ETIMEDOUT','ESOCKETTIMEDOUT'].includes(e?.code))return done('http_timeout');
    if(tlsCode(e?.code))return done('tls_validation_failed');
    if(['TRANSPORT_POLICY_BLOCKED','LOOKUP_HOST_MISMATCH','URL_POLICY_BLOCKED'].includes(e?.code))return done('transport_policy_blocked');
    return done('http_connection_indeterminate');
   }
   if(!Number.isInteger(r?.status)||r.status<100||r.status>599)return done('http_indeterminate');
   used.last_http_status=r.status;
   if(r.status===429||r.status===503)cooldown.add(host);
   if(REDIRECTS.has(r.status)){
    if(!r.location)return done('redirect_unresolved');
    let next;try{next=redirectUrl(current,r.location,t.source_url);}
    catch(e){return done(e?.code==='CROSS_HOST_REDIRECT_BLOCKED'?'cross_host_redirect_requires_review':'redirect_policy_blocked');}
    if(visited.has(next))return done('redirect_loop');
    if(used.redirects_followed>=LIMITS.maximumRedirects||used.attempts>=LIMITS.attemptsPerTarget)return done('redirect_limit_reached');
    if(clock()>=targetDeadline)return done(clock()>=deadline?'not_completed_run_budget':'target_timeout');
    visited.add(next);used.redirects_followed++;current=next;continue;
   }
   if((r.status===405||r.status===501)&&method==='HEAD'&&!fallback){
    if(used.attempts>=LIMITS.attemptsPerTarget)return done('http_method_unsupported');
    fallback=true;method='GET';continue;
   }
   return done(classifyHttp(r.status,method,used.redirects_followed));
  }
  return done('target_attempt_limit');
 }
 for(const t of plan.targets){results.push(await checkTarget(t));}
 const counts={};for(const r of results)counts[r.status]=(counts[r.status]??0)+1;
 const attempted=results.filter(r=>r.attempts>0).length;
 const notCompleted=results.filter(r=>r.status.startsWith('not_')).length;
 const attention=results.filter(r=>r.status!==directState&&!r.status.startsWith('not_')).length;
 const reachable=results.filter(r=>r.status===directState||r.status==='redirect_reachable_unreviewed').length;
 const exit_code=notCompleted?3:attention?2:0;
 const status=notCompleted?'source_checks_partial':attention?'source_attention_required':'source_checks_completed';
 return {status,exit_code,budget:{...counters,maximum_attempts:LIMITS.maximumAttempts,maximum_targets:LIMITS.maximumTargets,
  elapsed_network_phase_ms:Math.max(0,Math.round(clock()-start)),maximum_network_phase_ms:LIMITS.runTimeoutMs},
  selected_targets:plan.selected_targets,attempted_targets:attempted,reachable_http_responses:reachable,
  targets_requiring_transport_attention:attention,targets_not_completed:notCompleted,outcomes:counts,results};
}
