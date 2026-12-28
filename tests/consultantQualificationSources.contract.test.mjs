// Offline synthetic fixtures; all network adapters below are mocked. No actual
// source HTTP requests or reads of the operator's approved qualification manifest.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {spawnSync,execFile} from 'node:child_process';
import {LIMITS,digest,makePlan,safeSourceUrl,redirectUrl,isPublicIPv4,pinIPv4,resolvePublicA,requestHeaders,checkPlan}
 from '../scripts/consultant-qualifications/sourceAvailabilityCore.mjs';
import {PINS,parseArgs,validateRegistry,execute} from '../scripts/consultant-qualifications/monitorSources.mjs';

const repo=fs.realpathSync(process.cwd()),cli=fileURLToPath(new URL('../scripts/consultant-qualifications/monitorSources.mjs',import.meta.url));
const registryPath=fileURLToPath(new URL('../scripts/consultant-qualifications/sourceExceptions.json',import.meta.url));
const registry=JSON.parse(fs.readFileSync(registryPath,'utf8'));
const hash=b=>createHash('sha256').update(b).digest('hex');
const normalize=b=>b.toString('utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
const freshnessPath='scripts/consultant-qualifications/monitorFreshness.mjs',target='data/consultantQualifications.json';
const configPath='scripts/contact-enrichment/coverage5b-baseline.json',config=JSON.parse(normalize(fs.readFileSync(path.join(repo,configPath))));
const dependencies=['services/consultantDirectory/canonical.mjs','services/consultantDirectory/prior.mjs',
 'services/consultantDirectory/qualifications.mjs','scripts/contact-enrichment/coverage5b.mjs',freshnessPath,configPath,...config.manifests.map(r=>'data/'+r.file)];
const {loadPrior}=await import(pathToFileURL(path.join(repo,dependencies[1])).href);
const qual=await import(pathToFileURL(path.join(repo,dependencies[2])).href);
const {prior,deps}=await loadPrior(repo),index=qual.identityIndex(prior,deps);
const exceptions=new Set(registry.exceptions.map(r=>r.directory_key)),firms=[...index.keys()].filter(k=>!exceptions.has(k));
const now=qual.todayUtc(),anchor='2026-12-27',offset=(d,n)=>new Date(Date.parse(d)+n*86400000).toISOString().slice(0,10);
const specialties=Object.keys(qual.SPECIALTIES);
function syntheticManifest(){
 const rows=firms.flatMap((key,i)=>{
  const firm=index.get(key),values=[specialties[0],specialties[1],...(i<136?[specialties[2]]:[])];
  return values.map((value,j)=>{
   const claim={directory_key:key,firm_name:firm.name,kind:'service',value,source_kind:'firm_published',
    source_url:'https://'+firm.host+(i<19&&j===1?'/synthetic-extra-source/':'/'),source_publisher:firm.name,
    source_observed_on:now,evidence_summary:'Synthetic source-monitor fixture only; not real evidence.',valid_until:null};
   return {id:qual.digest(claim),claim,reviewed_on:now,reviewer:'Synthetic fixture reviewer'};
  });
 });
 return qual.makeManifest(rows);
}
const manifest=syntheticManifest(),syntheticRegistry={...registry,baseline_manifest_sha256:manifest.content_sha256};
assert.equal(manifest.records.length,736);
assert.equal(new Set(manifest.records.map(r=>r.claim.source_url)).size,319);
const plan=(asOf=anchor,mode='daily')=>makePlan({manifest,registry:syntheticRegistry,asOf,mode});
const one=(url='https://public-source.org/page')=>({source_url:url,source_group:'approved_evidence',claim_ids:['fixture1'],directory_keys:['directory:web:public-source.org']});
const selected=(targets=[one()])=>({targets,selected_targets:targets.length});
const error=code=>({code});
function adapter({answers=[{status:200}],dns=['93.184.216.34'],resolveHook,sendHook}={}){
 let time=0;const requests=[],lookups=[];
 return {requests,lookups,transport:{
  clock:()=>time,sleep:async ms=>{time+=ms;},
  resolveA:async (host,ms)=>{lookups.push({host,ms});return resolveHook?resolveHook(host,ms,()=>lookups.length,n=>{time+=n;}):dns;},
  send:async request=>{requests.push({...request,time});
   if(sendHook)return sendHook(request,requests.length,n=>{time+=n;});
   const item=answers[Math.min(requests.length-1,answers.length-1)];
   if(item instanceof Error)throw item;
   return item;
  }
 }};
}
const err=code=>Object.assign(Error('Synthetic private diagnostic must never be emitted'),{code});
function isolated(t,{fixturePins=true}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'vs-cm52-test-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const rel of dependencies){const dest=path.join(root,rel);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(path.join(repo,rel),dest);}
 const file=path.join(root,target);fs.writeFileSync(file,JSON.stringify(manifest,null,2)+'\n');
 const reg=path.join(root,'test-sourceExceptions.json');fs.writeFileSync(reg,JSON.stringify(syntheticRegistry,null,2)+'\n');
 const fresh=path.join(root,freshnessPath);
 let pins=PINS;
 if(fixturePins){
  // Isolated copy only: replace the single production checksum in CM.5.1 with
  // the synthetic checksum. This modified executable is never shipped/installed.
  const source=fs.readFileSync(fresh,'utf8').replace(PINS.manifest_sha256,manifest.content_sha256);
  fs.writeFileSync(fresh,source);
  pins={...PINS,manifest_sha256:manifest.content_sha256,freshness_module_sha256:hash(normalize(fs.readFileSync(fresh))),
   exception_registry_sha256:hash(normalize(fs.readFileSync(reg)))};
 }
 const fileHashes=()=>{
  const scan=d=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?scan(path.join(d,e.name)):[path.join(d,e.name)]);
  return Object.fromEntries(scan(root).sort().map(f=>[path.relative(root,f),hash(fs.readFileSync(f))]));
 };
 const run=(args=[],transport)=>execute({args,root,asOf:now,pins,registryPath:reg,transport});
 return {root,file,reg,fresh,pins,run,fileHashes};
}
const noMutations=r=>{
 for(const k of ['database_connections','database_writes','provider_requests','application_files_changed','qualification_records_changed','automatic_approvals','automatic_renewals','deployments','rankings_created','research_exceptions_resolved'])assert.equal(r[k],0,k);
 for(const k of ['independent_professional_quality_verified','contact_delivery_verified','live_directory_database_reconciled','source_content_reviewed','source_meaning_revalidated','authorization_to_deploy','outreach_authorized','automatic_source_replacement'])assert.equal(r[k],false,k);
 assert(!JSON.stringify(r).includes('Synthetic fixture reviewer'));assert(!JSON.stringify(r).includes('Synthetic source-monitor fixture only'));
};

test('production pins, exact CM.5.1 executable and five closed exception identities match',()=>{
 assert.equal(PINS.cm51_deployed_commit,'da262d0');
 assert.equal(PINS.manifest_sha256,'1a83652a39ee3aa5784f718d690b181e77f3e0e6298f179271dddc05b6d00b66');
 assert.equal(hash(normalize(fs.readFileSync(path.join(repo,freshnessPath)))),PINS.freshness_module_sha256);
 assert.equal(hash(normalize(fs.readFileSync(registryPath))),PINS.exception_registry_sha256);
 assert.equal(firms.length,300);assert.equal(exceptions.size,5);
 assert(registry.exceptions.every(r=>r.status==='withheld_source_exception'));
});
test('319 approved URL targets are deduplicated from 736 claims, plus five exceptions',()=>{
 const p=plan();assert.equal(p.total_source_urls,324);assert.equal(p.approved_source_urls,319);
 assert.equal(p.exception_source_urls,5);assert.equal(p.selected_targets,22);
 assert.equal(p.selected_approved_sources,21);assert.equal(p.selected_exception_sources,1);
 assert.equal(p.approved_evidence_rotation_days,16);assert.equal(p.exception_rotation_days,5);
 assert.equal(plan().plan_sha256,p.plan_sha256);
});
test('16 consecutive UTC days cover all approved URLs exactly once, 5 days cover every exception',()=>{
 const included=[],held=[];
 for(let i=0;i<16;i++){const day=plan(offset(anchor,i));included.push(...day.targets.filter(t=>t.source_group==='approved_evidence'));if(i<5)held.push(...day.targets.filter(t=>t.source_group==='withheld_exception'));}
 assert.equal(included.length,319);assert.equal(new Set(included.map(t=>t.source_url)).size,319);
 assert.equal(included.reduce((n,t)=>n+t.claim_ids.length,0),736);
 assert.equal(held.length,5);assert.equal(new Set(held.map(t=>t.directory_keys[0])).size,5);
 assert.equal(plan(offset(anchor,15)).selected_approved_sources,4);
 assert.equal(plan(offset(anchor,15)).selected_targets,5);
 assert.equal(plan(offset(anchor,16)).approved_slice,1);
 assert.equal(plan(offset(anchor,5)).exception_slice,1);
 assert.throws(()=>plan('2026-12-26'),error('INVALID_MONITOR_DATE'));
});
test('exception-only plan selects all five hold sources, never approved claims',()=>{
 const p=plan(anchor,'exceptions_only');assert.equal(p.selected_targets,5);
 assert.equal(p.selected_linked_claims,0);assert.equal(p.approved_slice,null);
 assert(p.targets.every(t=>t.source_group==='withheld_exception'&&t.next_review_requirement));
});
test('URL policy rejects downgrade, credentials, IPs, noncanonical ports, query/fragment and private names',()=>{
 for(const value of ['http://public-source.org/','https://user:pw@public-source.org/','https://127.0.0.1/','https://[::1]/','https://public-source.org:444/','https://public-source.org:443/','https://public-source.org/?x=1','https://public-source.org/#','https://local/','https://source.internal/','https://example.com/','https://public-source.org./','https://public-source.org/ x','https://public-source.org/\\@other.org']){
  assert.throws(()=>safeSourceUrl(value),error('URL_POLICY_BLOCKED'),value);
 }
 assert.equal(safeSourceUrl('https://www.public-source.org/a%20b').hostname,'www.public-source.org');
});
test('redirects permit only same normalized host HTTPS with safe path; no query or cross-host',()=>{
 const orig='https://public-source.org/a';
 assert.equal(redirectUrl(orig,'/new',orig),'https://public-source.org/new');
 assert.equal(redirectUrl(orig,'https://www.public-source.org/new',orig),'https://www.public-source.org/new');
 for(const x of ['http://public-source.org/','https://public-source.org/?id=1','https://127.0.0.1/','//user:pw@public-source.org/','https://public-source.org:8443/','https://public-source.org/?','/new#x']){
  assert.throws(()=>redirectUrl(orig,x,orig),error('REDIRECT_POLICY_BLOCKED'));
 }
 for(const x of ['https://another-source.org/','https://sub.public-source.org/','//public-source.org.evil.org/'])assert.throws(()=>redirectUrl(orig,x,orig),error('CROSS_HOST_REDIRECT_BLOCKED'));
});
test('IPv4 deny rules block private, metadata, CGNAT, multicast, documentation, reserved, IPv6 and mixed answers',()=>{
 for(const ip of ['0.0.0.0','10.2.3.4','100.64.0.1','100.100.100.200','127.0.0.1','169.254.169.254','172.16.0.1','172.31.255.254','192.0.0.1','192.0.2.1','192.168.0.1','192.88.99.1','198.18.0.1','198.19.0.1','198.51.100.1','203.0.113.1','224.0.0.1','240.0.0.1','255.255.255.255','168.63.129.16','::1','::ffff:127.0.0.1','2001:4860:4860::8888','127.1','0177.0.0.1','not-an-ip']){
  assert.equal(isPublicIPv4(ip),false,ip);
 }
 assert(isPublicIPv4('93.184.216.34'));assert(isPublicIPv4('8.8.8.8'));
 assert.throws(()=>pinIPv4(['93.184.216.34','10.0.0.1']),error('DNS_ADDRESS_POLICY_BLOCKED'));
 assert.throws(()=>pinIPv4([]),error('DNS_NO_USABLE_IPV4'));
 assert.equal(pinIPv4(['93.184.216.34','8.8.8.8']),'8.8.8.8');
});
test('TLS header adapter pins actual lookup address, disables shared agents, and destroys response without body reads',async()=>{
 let options,closed=false,ended=false;
 const fakeRequest=(opt,cb)=>{
  options=opt;const req=new EventEmitter();
  req.end=()=>{ended=true;queueMicrotask(()=>{const res=new EventEmitter();res.statusCode=302;res.headers={location:'/next','set-cookie':'sensitive'};res.destroy=()=>{closed=true;};
   res.on('data',()=>assert.fail('should not read content'));cb(res);});};
  req.destroy=()=>{};return req;
 };
 const r=await requestHeaders({url:'https://public-source.org/path',ip:'93.184.216.34',method:'HEAD',timeoutMs:500},fakeRequest);
 assert.deepEqual(r,{status:302,location:'/next'});assert(closed&&ended);
 assert.equal(options.hostname,'public-source.org');assert.equal(options.servername,'public-source.org');assert.equal(options.rejectUnauthorized,true);
 assert.equal(options.agent,false);assert.equal(options.family,4);assert.equal(options.autoSelectFamily,false);
 assert.equal(options.headers.Cookie,undefined);assert.equal(options.headers.Authorization,undefined);assert.equal(options.headers.Range,undefined);
 options.lookup('public-source.org',{all:true},(e,a)=>{assert.ifError(e);assert.deepEqual(a,[{address:'93.184.216.34',family:4}]);});
 options.lookup('public-source.org',{all:false},(e,a,f)=>{assert.ifError(e);assert.equal(a,'93.184.216.34');assert.equal(f,4);});
 options.lookup('wrong-source.org',{},e=>assert.equal(e.code,'LOOKUP_HOST_MISMATCH'));
 let getRange;
 await requestHeaders({url:'https://public-source.org/path',ip:'93.184.216.34',method:'GET',timeoutMs:500},(o,c)=>{getRange=o.headers.Range;return fakeRequest(o,c);});
 assert.equal(getRange,'bytes=0-0');
 assert.throws(()=>requestHeaders({url:'https://public-source.org/',ip:'127.0.0.1',method:'HEAD',timeoutMs:500},fakeRequest),error('TRANSPORT_POLICY_BLOCKED'));
});
test('absolute header timeout destroys the request even with no socket response',async()=>{
 let destroyed=false;
 const fake=()=>{const req=new EventEmitter();req.end=()=>{};req.destroy=()=>{destroyed=true;};return req;};
 await assert.rejects(requestHeaders({url:'https://public-source.org/',ip:'93.184.216.34',method:'HEAD',timeoutMs:10},fake),error('HEADER_TIMEOUT'));
 assert(destroyed);
});
test('reachable HEAD 2xx does not imply source content review or qualification renewal',async()=>{
 const a=adapter(),r=await checkPlan(selected(),a.transport);
 assert.equal(r.exit_code,0);assert.equal(r.status,'source_checks_completed');
 assert.equal(r.results[0].status,'http_reachable_unreviewed');assert.equal(r.results[0].source_content_reviewed,false);
 assert.equal(r.budget.http_requests,1);assert.equal(r.budget.dns_queries,1);assert.equal(a.requests[0].method,'HEAD');
});
test('HEAD 405/501 falls back once to minimal GET; other access failures do not retry',async()=>{
 for(const status of [405,501]){
  const a=adapter({answers:[{status},{status:206}]});const r=await checkPlan(selected(),a.transport);
  assert.equal(r.exit_code,0);assert.deepEqual(a.requests.map(q=>q.method),['HEAD','GET']);assert.equal(r.results[0].final_method,'GET');
 }
 const a=adapter({answers:[{status:403},{status:200}]});const r=await checkPlan(selected(),a.transport);
 assert.equal(r.results[0].status,'http_access_restricted');assert.equal(a.requests.length,1);
});
test('not-found, rate limiting, server and restricted responses are distinct transport observations',async()=>{
 for(const [code,state] of [[404,'http_not_found'],[410,'http_not_found'],[401,'http_access_restricted'],[429,'http_rate_limited'],[500,'http_temporary_failure'],[503,'http_temporary_failure'],[304,'redirect_unresolved'],[400,'http_indeterminate']]){
  const a=adapter({answers:[{status:code}]});const r=await checkPlan(selected(),a.transport);
  assert.equal(r.exit_code,2);assert.equal(r.results[0].status,state);assert.equal(r.budget.http_requests,1);
 }
});
test('503/429 defers other targets on the same normalized host without sending another request',async()=>{
 for(const code of [429,503]){
  const targets=[one(),one('https://www.public-source.org/next'),one('https://other-source.org/page')];
  const a=adapter({answers:[{status:code},{status:200}]});const r=await checkPlan(selected(targets),a.transport);
  assert.equal(r.exit_code,3);assert.equal(r.results[1].status,'not_attempted_host_cooldown');assert.equal(r.results[2].status,'http_reachable_unreviewed');
  assert.equal(r.budget.http_requests,2);
 }
});
test('same-host redirects trigger attention, re-resolve each hop and never replace the pinned URL',async()=>{
 const a=adapter({answers:[{status:301,location:'https://www.public-source.org/new'},{status:200}]});
 const r=await checkPlan(selected(),a.transport);
 assert.equal(r.exit_code,2);assert.equal(r.results[0].status,'redirect_reachable_unreviewed');
 assert.equal(r.results[0].redirects_followed,1);assert.equal(r.results[0].source_url,one().source_url);
 assert.deepEqual(a.lookups.map(l=>l.host),['public-source.org','www.public-source.org']);
 assert(!JSON.stringify(r).includes('/new'));
});
test('redirect to cross-host, private literal or query is withheld without fetching target',async()=>{
 for(const [loc,status] of [['https://external-source.org/new','cross_host_redirect_requires_review'],['https://127.0.0.1/','redirect_policy_blocked'],['/new?secret=MASK','redirect_policy_blocked']]){
  const a=adapter({answers:[{status:302,location:loc}]});const r=await checkPlan(selected(),a.transport);
  assert.equal(r.results[0].status,status);assert.equal(a.requests.length,1);
  assert(!JSON.stringify(r).includes('MASK'));assert(!JSON.stringify(r).includes('external-source.org'));
 }
});
test('redirect loops and the maximum three-attempt chain are bounded',async()=>{
 const loop=adapter({answers:[{status:302,location:'/page'}]});
 assert.equal((await checkPlan(selected(),loop.transport)).results[0].status,'redirect_loop');
 const chain=adapter({answers:[{status:302,location:'/a'},{status:302,location:'/b'},{status:302,location:'/c'}]});
 const r=await checkPlan(selected(),chain.transport);assert.equal(r.results[0].status,'redirect_limit_reached');assert.equal(r.budget.http_requests,3);
});
test('private/mixed DNS or rebinding on same-host redirect is blocked before HTTP',async()=>{
 const first=adapter({dns:['93.184.216.34','127.0.0.1']});
 let r=await checkPlan(selected(),first.transport);assert.equal(r.results[0].status,'dns_address_policy_blocked');assert.equal(r.budget.http_requests,0);
 const rebinding=adapter({answers:[{status:302,location:'/next'}],resolveHook:(h,m,get)=>get()===1?['93.184.216.34']:['10.0.0.1']});
 r=await checkPlan(selected(),rebinding.transport);assert.equal(r.results[0].status,'dns_address_policy_blocked');assert.equal(r.budget.http_requests,1);assert.equal(r.budget.dns_queries,2);
});
test('DNS failures, TLS validation and HTTP timeout are inconclusive, not false 404s',async()=>{
 for(const [code,state] of [['ENODATA','dns_no_usable_ipv4'],['ENOTFOUND','dns_no_usable_ipv4'],['DNS_TIMEOUT','dns_timeout'],['ESERVFAIL','dns_indeterminate']]){
  const a=adapter({resolveHook:()=>{throw err(code);}});const r=await checkPlan(selected(),a.transport);assert.equal(r.results[0].status,state);assert.equal(r.budget.http_requests,0);
 }
 for(const [code,state] of [['CERT_HAS_EXPIRED','tls_validation_failed'],['ERR_TLS_CERT_ALTNAME_INVALID','tls_validation_failed'],['HEADER_TIMEOUT','http_timeout'],['ECONNRESET','http_connection_indeterminate']]){
  const a=adapter({answers:[err(code)]});const r=await checkPlan(selected(),a.transport);assert.equal(r.results[0].status,state);
  assert(!JSON.stringify(r).includes('private diagnostic'));
 }
});
test('HTTP request pacing, no parallelism and maximum 66 attempts',async()=>{
 // Every target can spend up to 3 attempts (two redirects and final HEAD).
 const targets=Array.from({length:22},(_,i)=>one('https://host'+i+'.public-source.org/page'));
 const a=adapter({sendHook:(q,n)=>n%3===0?{status:200}:{status:302,location:n%3===1?'/a':'/b'}});
 const r=await checkPlan(selected(targets),a.transport);assert.equal(r.budget.http_requests,66);
 assert.equal(r.budget.attempts,66);assert.equal(r.budget.dns_queries,66);
 assert(a.requests.every((q,i)=>!i||q.time-a.requests[i-1].time>=LIMITS.minimumHttpGapMs));
 assert(r.results.every(x=>x.attempts===3));assert.equal(r.selected_targets,22);
 await assert.rejects(checkPlan(selected([...targets,one()]),a.transport),error('TARGET_LIMIT_EXCEEDED'));
});
test('global phase budget stops later targets and records partial run instead of fake success',async()=>{
 const targets=Array.from({length:22},(_,i)=>one('https://host'+i+'.public-source.org/page'));
 const a=adapter({resolveHook:(h,m,idx,advance)=>{advance(12000);return ['93.184.216.34'];}});
 const r=await checkPlan(selected(targets),a.transport);
 assert.equal(r.exit_code,3);assert.equal(r.status,'source_checks_partial');assert(r.targets_not_completed>0);assert(r.attempted_targets<22);assert.equal(r.budget.http_requests,0);
});
test('exception transport success never closes the hold',async()=>{
 const a=adapter();const p=plan(anchor,'exceptions_only');const r=await checkPlan(p,a.transport);
 assert.equal(r.results.length,5);assert(r.results.every(x=>x.exception_status==='withheld_source_exception'&&x.linked_claim_count===0&&x.next_review_requirement));
 assert.equal(r.exit_code,0);
});
test('strict CLI flags reject arbitrary URLs, dates, budget overrides, writes and combined modes',()=>{
 assert.deepEqual(parseArgs([]),{live:false,scope:'daily'});
 assert.deepEqual(parseArgs(['--live','--exceptions-only']),{live:true,scope:'exceptions_only'});
 for(const args of [['--url=https://other.org/'],['--as-of=2026-12-27'],['--max=1000'],['--baseline=evil'],['--apply'],['--preview','--live'],['--live','--live'],['--out=x']])assert.throws(()=>parseArgs(args),error('INVALID_MONITOR_ARGUMENT'));
});
test('registry validation refuses pin-compatible structural or identity drift',()=>{
 const fresh={inventory:{source_exception_keys:[...exceptions]}};
 assert.equal(validateRegistry(syntheticRegistry,fresh,{...PINS,manifest_sha256:manifest.content_sha256}),syntheticRegistry);
 const x=structuredClone(syntheticRegistry);x.exceptions[0].source_url='https://wrong-source.org/';
 assert.throws(()=>validateRegistry(x,fresh,{...PINS,manifest_sha256:manifest.content_sha256}),error('EXCEPTION_SOURCE_IDENTITY_MISMATCH'));
 const y=structuredClone(syntheticRegistry);y.exceptions[0].status='approved';
 assert.throws(()=>validateRegistry(y,fresh,{...PINS,manifest_sha256:manifest.content_sha256}),error('EXCEPTION_REGISTRY_INVALID'));
});
test('isolated offline preflight reads no network, writes no repo files, and validates actual CM.5.1 logic',async t=>{
 const f=isolated(t),before=f.fileHashes();
 const a=adapter({resolveHook:()=>assert.fail('preview must not use DNS'),sendHook:()=>assert.fail('preview must not use HTTP')});
 const r=await f.run([],a.transport);noMutations(r);
 assert.equal(r.status,'source_check_plan_ready');assert.equal(r.exit_code,0);assert.equal(r.baseline.verified,true);
 assert.equal(r.plan.total_source_urls,324);assert.equal(r.plan.selected_targets,22);assert.equal(r.source_network_requests,0);assert.equal(r.dns_queries,0);
 assert.equal(r.build,'CM52-SOURCE-AVAILABILITY-MONITOR-3');assert.equal(r.network_policy.dns_resolution_method,'system_lookup_isolated_child_process');
 assert.equal(r.network_policy.dns_override_or_direct_resolver_fallback,false);
 assert.deepEqual(f.fileHashes(),before);
});
test('isolated live daily and exception checks are read-only and re-validate after every run',async t=>{
 const f=isolated(t),before=f.fileHashes();
 for(const [args,n] of [[['--live'],22],[['--live','--exceptions-only'],5]]){
  const a=adapter(),r=await f.run(args,a.transport);noMutations(r);assert.equal(r.exit_code,0);
  assert.equal(r.run.results.length,n);assert.equal(r.source_network_requests,n);assert.equal(r.dns_queries,n);
  assert.equal(r.integrity.postflight_validated,true);assert.equal(r.integrity.inputs_unchanged_during_live_run,true);
  assert.deepEqual(f.fileHashes(),before);
 }
});
test('CM.5.1 executable tampering or exception registry tampering fails before any network',async t=>{
 const f=isolated(t),a=adapter(),original=fs.readFileSync(f.fresh);
 fs.appendFileSync(f.fresh,'\nthrow Error("PRIVATE INPUT");\n');let r=await f.run(['--live'],a.transport);
 assert.equal(r.code,'CM51_MONITOR_SOURCE_PIN_MISMATCH');assert.equal(r.source_network_requests,0);assert.equal(a.requests.length,0);
 fs.writeFileSync(f.fresh,original);fs.appendFileSync(f.reg,'\n');r=await f.run(['--live'],a.transport);
 assert.equal(r.code,'EXCEPTION_REGISTRY_PIN_MISMATCH');assert.equal(r.source_network_requests,0);assert.equal(a.requests.length,0);
});
test('a changed manifest during live checks invalidates result and preserves actual request count',async t=>{
 const f=isolated(t),a=adapter({sendHook:(q,n)=>{if(n===1)fs.appendFileSync(f.file,'\n');return {status:200};}});
 const r=await f.run(['--live'],a.transport);assert.equal(r.exit_code,1);assert.equal(r.code,'INPUT_CHANGED_DURING_LIVE_RUN');
 assert.equal(r.inventory,null);assert.equal(r.source_network_requests,22);assert.equal(r.dns_queries,22);noMutations(r);
});
test('existing publication lock and synthetic unapproved manifest under actual production CLI fail safely',async t=>{
 const f=isolated(t,{fixturePins:false}),a=adapter();
 // Actual production CLI uses the packaged real registry and unchanged CM.5.1 executable.
 const c=spawnSync(process.execPath,[cli,'--preview'],{cwd:f.root,encoding:'utf8',timeout:30000,windowsHide:true});
 assert.equal(c.error,undefined);assert.equal(c.status,1);const r=JSON.parse(c.stdout);
 assert.equal(r.code,'CM51_BASELINE_REJECTED_CM49_MANIFEST_PIN_MISMATCH');assert.equal(r.source_network_requests,0);
 const g=isolated(t);fs.writeFileSync(path.join(g.root,'data','.cm4-publication.lock'),'fixture lock');
 const blocked=await g.run(['--live'],a.transport);
 assert.equal(blocked.code,'CM51_BASELINE_REJECTED_PUBLICATION_IN_PROGRESS');assert.equal(a.requests.length,0);
});

test('R2 uses an isolated system getaddrinfo lookup, not direct DNS, with a fixed program and bounded execution',async()=>{
 let captured;
 const fake=(binary,args,opts,cb)=>{
  captured={binary,args,opts};cb(null,JSON.stringify({ok:true,addresses:['93.184.216.34','8.8.8.8']}),'');
 };
 const addresses=await resolvePublicA('public-source.org',2499.9,fake);
 assert.deepEqual(addresses,['93.184.216.34','8.8.8.8']);
 assert.equal(captured.binary,process.execPath);
 assert.deepEqual(captured.args.slice(0,2),['--input-type=module','-e']);
 assert.match(captured.args[2],/lookup\(process\.argv\[1\],\{family:4,all:true,order:'verbatim'\}\)/);
 assert(!captured.args[2].includes('resolve4'));
 assert.deepEqual(captured.args.slice(3),['--','public-source.org']);
 assert.equal(captured.opts.shell,false);assert.equal(captured.opts.windowsHide,true);
 assert.equal(captured.opts.timeout,2499);assert.equal(captured.opts.killSignal,'SIGKILL');assert.equal(captured.opts.maxBuffer,8192);
 assert.equal(captured.opts.env.NODE_OPTIONS,undefined);assert.equal(captured.opts.env.NODE_V8_COVERAGE,undefined);
 assert(!Object.keys(captured.opts.env).some(k=>/API_KEY|DATABASE_URL|TOKEN|SECRET/i.test(k)));
});
test('R2 actual helper child returns numeric loopback without external DNS; parent blocks it from transport',async()=>{
 // Test-only child argv substitution: a numeric literal is resolved locally by
 // getaddrinfo, never a live website request. The production CLI cannot do this.
 const testExec=(binary,args,opts,cb)=>execFile(binary,[...args.slice(0,-1),'127.0.0.1'],opts,cb);
 const addresses=await resolvePublicA('public-source.org',2500,testExec);
 assert.deepEqual(addresses,['127.0.0.1']);
 assert.throws(()=>pinIPv4(addresses),error('DNS_ADDRESS_POLICY_BLOCKED'));
});
test('R2 hard process timeout kills a deliberately stuck isolated child',async()=>{
 const testExec=(binary,args,opts,cb)=>execFile(binary,['-e','setTimeout(()=>{},10000)'],opts,cb);
 const started=Date.now();
 await assert.rejects(resolvePublicA('public-source.org',100,testExec),error('DNS_TIMEOUT'));
 assert(Date.now()-started<8000,'The child timeout must not wait for the 10-second fixture');
});
test('R2 rejects unsafe host inputs before launching a helper',async()=>{
 const blocked=()=>assert.fail('Unsafe host must never launch a helper');
 for(const h of ['127.0.0.1','localhost','source.internal','public-source.org/path','user@public-source.org','public-source.org:443','PUBLIC-SOURCE.ORG'])await assert.rejects(resolvePublicA(h,2500,blocked),error('DNS_HOST_POLICY_BLOCKED'));
});
test('R2 validates helper JSON and output bounds; no raw error details escape',async()=>{
 const call=(err,stdout)=>resolvePublicA('public-source.org',2500,(_a,_b,_c,cb)=>cb(err,stdout,'PRIVATE STDERR'));
 for(const text of ['not-json','null','{"ok":true,"addresses":["::1"]}','{"ok":true,"addresses":["not-an-address"]}','{"ok":true,"addresses":[],"extra":true}','x'.repeat(8193)]){
  await assert.rejects(call(null,text),error('DNS_RESOLVER_RESPONSE_INVALID'));
 }
 await assert.rejects(call({code:'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',killed:true},''),error('DNS_RESOLVER_RESPONSE_INVALID'));
 await assert.rejects(call({code:'EACCES'},''),error('DNS_RESOLVER_PROCESS_ERROR'));
 await assert.rejects(call({killed:true},''),error('DNS_TIMEOUT'));
 await assert.rejects(call(null,JSON.stringify({ok:false,code:'ECONNREFUSED'})),error('ECONNREFUSED'));
 await assert.rejects(call(null,JSON.stringify({ok:false,code:'PRIVATE ERROR MESSAGE'})),error('DNS_LOOKUP_FAILED'));
});
test('R2 DNS error codes distinguish resolver refusal, temporary lookup failure and helper failure',async()=>{
 for(const [code,status] of [['ECONNREFUSED','dns_resolver_unavailable'],['EAI_AGAIN','dns_lookup_temporary_failure'],['DNS_RESOLVER_PROCESS_ERROR','dns_resolver_process_failure'],['DNS_RESOLVER_RESPONSE_INVALID','dns_resolver_process_failure']]){
  const a=adapter({resolveHook:()=>{throw err(code);}});
  const r=await checkPlan(selected(),a.transport);
  assert.equal(r.exit_code,2);assert.equal(r.results[0].status,status);
  assert.equal(r.results[0].dns_error_code,code);assert.equal(r.budget.http_requests,0);
  assert(!JSON.stringify(r).includes('private diagnostic'));
 }
});
test('R2 system answer retains private-address blocking and never switches to alternate DNS',async()=>{
 const a=adapter({dns:['93.184.216.34','192.168.0.1']});
 const r=await checkPlan(selected(),a.transport);
 assert.equal(r.results[0].status,'dns_address_policy_blocked');
 assert.equal(r.results[0].dns_error_code,'DNS_ADDRESS_POLICY_BLOCKED');
 assert.equal(r.budget.dns_queries,1);assert.equal(r.budget.http_requests,0);
});
