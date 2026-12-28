// Synthetic fixtures only. Never write or read the operator's reviewed qualification manifest.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {BASELINE,claimDeadline,evaluateFreshness,runMonitor} from '../scripts/consultant-qualifications/monitorFreshness.mjs';

const repo=fs.realpathSync(process.cwd());
const cli=fileURLToPath(new URL('../scripts/consultant-qualifications/monitorFreshness.mjs',import.meta.url));
const sourceFiles=[
 'services/consultantDirectory/canonical.mjs','services/consultantDirectory/prior.mjs',
 'services/consultantDirectory/qualifications.mjs','scripts/contact-enrichment/coverage5b.mjs'
];
const configPath='scripts/contact-enrichment/coverage5b-baseline.json';
const config=JSON.parse(fs.readFileSync(path.join(repo,configPath),'utf8').replace(/^\uFEFF/,''));
const dependencies=[...sourceFiles,configPath,...config.manifests.map(m=>'data/'+m.file)];
const target='data/consultantQualifications.json';
const {loadPrior}=await import(pathToFileURL(path.join(repo,sourceFiles[1])).href);
const qual=await import(pathToFileURL(path.join(repo,sourceFiles[2])).href);
const {prior,deps}=await loadPrior(repo),index=qual.identityIndex(prior,deps);
const DAY=86400000,now=qual.todayUtc(),offset=(d,n)=>new Date(Date.parse(d)+n*DAY).toISOString().slice(0,10);
const hash=b=>createHash('sha256').update(b).digest('hex');
const ids=[...index.keys()].filter(k=>!BASELINE.exception_keys.includes(k));
const first=ids[0],second=ids[1];
const specialties=Object.keys(qual.SPECIALTIES);
const fixtureRecord=(key,value,source=now,review=source,extra={})=>{
 const i=index.get(key);
 const claim={directory_key:key,firm_name:i.name,kind:'service',value,source_kind:'firm_published',
  source_url:'https://'+i.host+'/',source_publisher:i.name,source_observed_on:source,
  evidence_summary:'Synthetic freshness test fixture only; not an approved real claim.',valid_until:null,...extra};
 return {id:qual.digest(claim),claim,reviewed_on:review,reviewer:'Synthetic fixture reviewer'};
};
const fixtureCred=(key,source=now,until=offset(source,20))=>fixtureRecord(key,'Synthetic credential',source,source,{
 kind:'credential',source_kind:'issuer_published',source_url:'https://aapor.org/',source_publisher:'Synthetic issuer',valid_until:until});
function fullManifest(source=now){
 const records=ids.flatMap((k,i)=>[fixtureRecord(k,specialties[0],source),fixtureRecord(k,specialties[1],source),...(i<136?[fixtureRecord(k,specialties[2],source)]:[])]);
 return qual.makeManifest(records);
}
function fixtureBaseline(m){
 const documented=new Set(m.records.map(r=>r.claim.directory_key));
 return {...BASELINE,commit:'synthetic-fixture',manifest_sha256:m.content_sha256,published_claims:m.records.length,
  documented_firms:documented.size,exception_keys:[...index.keys()].filter(k=>!documented.has(k)).sort()};
}
const full=fullManifest();
assert.equal(full.records.length,736);
assert.equal(new Set(full.records.map(r=>r.claim.directory_key)).size,300);
const evaluate=(m,asOf=now,options={})=>evaluateFreshness({manifest:m,index,prior,qual,asOf,baseline:fixtureBaseline(m),...options});
function isolated(t,m=full){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'vs-cm51-test-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const rel of dependencies){
  const dest=path.join(root,rel);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(path.join(repo,rel),dest);
 }
 const p=path.join(root,target);fs.writeFileSync(p,JSON.stringify(m,null,2)+'\n');
 const inventory=()=>{
  const scan=dir=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>{
   const p=path.join(dir,e.name);return e.isDirectory()?scan(p):[p];
  });
  return Object.fromEntries(scan(root).sort().map(p=>[path.relative(root,p),hash(fs.readFileSync(p))]));
 };
 const run=(args=[],script=cli)=>{
  const c=spawnSync(process.execPath,[script,...args],{cwd:root,encoding:'utf8',timeout:30000,windowsHide:true});
  assert.equal(c.error,undefined);assert.equal(c.stderr,'');return {exit:c.status,report:JSON.parse(c.stdout)};
 };
 return {root,p,inventory,run};
}
const error=code=>({code});
const assertSafe=r=>{
 for(const k of ['database_connections','database_writes','provider_requests','source_network_requests','application_files_changed','qualification_records_changed','automatic_approvals','deployments','rankings_created'])assert.equal(r[k],0,k);
 for(const k of ['outreach_authorized','independent_professional_quality_verified','contact_delivery_verified','source_availability_rechecked','live_directory_database_reconciled','authorization_to_deploy'])assert.equal(r[k],false,k);
 assert(!JSON.stringify(r).includes('Synthetic fixture reviewer'));
 assert(!JSON.stringify(r).includes('Synthetic freshness test fixture only'));
};

test('CM.5.4 reviewed production pins retain the CM.4 historical anchor and the canonical identity partition',()=>{
 assert.equal(BASELINE.commit,'0c42cd6');
 assert.equal(BASELINE.manifest_sha256,'1a83652a39ee3aa5784f718d690b181e77f3e0e6298f179271dddc05b6d00b66');
 assert.equal(index.size,305);assert.equal(BASELINE.canonical_firms,305);assert.equal(BASELINE.published_claims,736);
 assert.equal(BASELINE.documented_firms,300);assert.equal(BASELINE.exception_keys.length,5);
 assert.equal(fixtureBaseline(full).identity_sha256,qual.digest([...index].sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0)));
 assert.deepEqual(fixtureBaseline(full).exception_keys,[...BASELINE.exception_keys]);
 assert(Object.isFrozen(BASELINE));assert(Object.isFrozen(BASELINE.exception_keys));
});
test('healthy full synthetic baseline reconciles 736 records, 300 active firms, 5 exceptions',()=>{
 const r=evaluate(full);assertSafe(r);
 assert.equal(r.status,'healthy');assert.equal(r.exit_code,0);assert.equal(r.ok,true);
 assert.equal(r.inventory.canonical_firms,305);assert.equal(r.inventory.published_claims,736);
 assert.equal(r.inventory.historically_documented_firms,300);assert.equal(r.inventory.active_documented_firms,300);
 assert.equal(r.inventory.active_documentation_pct,98.36);assert.equal(r.inventory.expired_claims,0);
 assert.equal(r.inventory.source_exception_firms,5);assert.equal(r.inventory.firms_without_active_claims,5);
 assert.equal(r.freshness.earliest_future_inactive_on,offset(now,366));
 assert.deepEqual(r.alerts,[]);assert.equal(r.action_items.count,0);
});
test('365 days is still active and the next UTC day is first inactive',()=>{
 const m=qual.makeManifest([fixtureRecord(first,specialties[0],now)]);
 assert.equal(evaluate(m,offset(now,365)).inventory.active_claims,1);
 const expired=evaluate(m,offset(now,366));assert.equal(expired.status,'expired_evidence');assert.equal(expired.exit_code,3);
 assert.equal(expired.inventory.active_claims,0);assert.equal(expired.inventory.expired_claims,1);assert.equal(expired.freshness.earliest_future_inactive_on,null);
 assert.equal(expired.action_items.items[0].days_until_inactive,0);
 assert.deepEqual(expired.action_items.items[0].limiting_factors,['source_age','review_age']);
 assert.equal(evaluate(m,offset(now,367)).action_items.items[0].days_until_inactive,-1);
});
test('source observation sets the deadline even if reviewed later',()=>{
 const row=fixtureRecord(first,specialties[0],offset(now,-10),now);
 const d=claimDeadline(row);assert.equal(d.inactive_on,offset(now,356));
 assert.deepEqual(d.reasons,['source_age']);
});
test('credential valid_until is inclusive; first inactive date and limiting reason are correct',()=>{
 const c=fixtureCred(first,now,offset(now,5));
 const m=qual.makeManifest([c]);assert.equal(evaluate(m,offset(now,5)).inventory.active_claims,1);
 const d=evaluate(m,offset(now,6));assert.equal(d.inventory.expired_claims,1);
 assert.deepEqual(d.action_items.items[0].limiting_factors,['credential_validity']);
 const tie=fixtureCred(first,now,offset(now,365));
 assert.deepEqual(claimDeadline(tie).reasons,['source_age','review_age','credential_validity']);
});
test('warning thresholds at 30, 60 and 90 days are inclusive, day 91 is healthy',()=>{
 for(const [days,band] of [[91,'beyond_90_days'],[90,'61_to_90_days'],[61,'61_to_90_days'],[60,'31_to_60_days'],[31,'31_to_60_days'],[30,'within_30_days'],[1,'within_30_days']]){
  const r=evaluate(full,offset(now,366-days));
  assert.equal(r.exit_code,days===91?0:2);assert.equal(r.freshness.mutually_exclusive_claim_bands[band],736);
  assert.equal(r.freshness.claims_inactive_within_90_days,days<=90?736:0);
  assert.equal(r.freshness.claims_inactive_within_60_days,days<=60?736:0);
  assert.equal(r.freshness.claims_inactive_within_30_days,days<=30?736:0);
 }
});
test('mixed deadlines separate cumulative windows, exclusive bins, and expired rows',()=>{
 const offsets=[0,1,30,31,60,61,90,91];
 const rows=offsets.map((n,i)=>fixtureRecord(first,specialties[i],offset(now,n-366)));
 const r=evaluate(qual.makeManifest(rows));assert.equal(r.exit_code,3);assert.equal(r.inventory.expired_claims,1);
 assert.equal(r.inventory.active_claims,7);
 assert.deepEqual(r.freshness.mutually_exclusive_claim_bands,{inactive:1,within_30_days:2,'31_to_60_days':2,'61_to_90_days':2,beyond_90_days:1});
 assert.equal(r.freshness.claims_inactive_within_30_days,2);assert.equal(r.freshness.claims_inactive_within_60_days,4);assert.equal(r.freshness.claims_inactive_within_90_days,6);
 assert.deepEqual(r.alerts.map(a=>a.code),['QUALIFICATION_EVIDENCE_EXPIRED','QUALIFICATION_RENEWAL_DUE']);
});
test('historically documented and active firm counts are separate; last-active-claim risk is per firm',()=>{
 const m=qual.makeManifest([
  fixtureRecord(first,specialties[0],offset(now,-366)),fixtureRecord(first,specialties[1],offset(now,-346)),
  fixtureRecord(second,specialties[0],offset(now,-345)),fixtureRecord(second,specialties[1],offset(now,-285))
 ]);
 const r=evaluate(m);assert.equal(r.inventory.historically_documented_firms,2);assert.equal(r.inventory.active_documented_firms,2);
 assert.equal(r.freshness.firms_losing_last_active_claim_within_30_days,1);
 assert.equal(r.freshness.firms_losing_last_active_claim_within_60_days,1);
 assert.equal(r.freshness.firms_losing_last_active_claim_within_90_days,2);
 const later=evaluate(m,offset(now,20));assert.equal(later.inventory.historically_documented_firms,2);
 assert.equal(later.inventory.active_documented_firms,1);assert.equal(later.inventory.historically_documented_firms_without_active_claims,1);
});
test('default alerts are bounded; details return all affected claim metadata with no reviewer, source URL or evidence text',()=>{
 const day=offset(now,366),brief=evaluate(full,day),detail=evaluate(full,day,{details:true});
 assert.equal(brief.action_items.count,736);assert.equal(brief.action_items.returned,20);assert.equal(brief.action_items.truncated,true);
 assert.equal(detail.action_items.returned,736);assert.equal(detail.action_items.truncated,false);assertSafe(detail);
 assert(detail.action_items.items.every(x=>!('reviewer'in x)&&!('source_url'in x)&&!('evidence_summary'in x)));
 assert.equal(detail.inventory.active_documented_firms,0);assert.equal(detail.inventory.historically_documented_firms,300);
 assert.equal(detail.inventory.source_exception_firms,5);
});
test('calendar arithmetic follows UTC through leap day without a calendar-year shortcut',()=>{
 const row=fixtureRecord(first,specialties[0],'2028-02-29','2028-02-29');
 assert.equal(claimDeadline(row).inactive_on,'2029-03-01');
 const m=qual.makeManifest([row]);assert.equal(evaluate(m,'2029-02-28').inventory.active_claims,1);
 assert.equal(evaluate(m,'2029-03-01').inventory.expired_claims,1);
});
test('bad UTC date fails rather than producing a healthy result',()=>{
 for(const value of ['2027-02-30','2026-12-27T00:00:00Z','12/27/2026',null])assert.throws(()=>evaluate(full,value),error('UTC_DATE_INVALID'));
});
test('a tampered checksum or malformed manifest cannot yield coverage',()=>{
 assert.throws(()=>evaluate({...full,content_sha256:'0'.repeat(64)}),error('QUALIFICATION_MANIFEST_INVALID'));
 const changed=structuredClone(full);changed.records[0].reviewer='Different synthetic reviewer';
 assert.throws(()=>evaluate(changed),error('QUALIFICATION_MANIFEST_INVALID'));
});
test('a structurally valid, recomputed but unapproved manifest change fails the independent production pin',()=>{
 assert.throws(()=>evaluate(full,now,{baseline:BASELINE}),error('CM49_MANIFEST_PIN_MISMATCH'));
 const changed=qual.makeManifest(full.records.map((r,i)=>i===0?{...r,reviewer:'Changed synthetic reviewer'}:r));
 assert.throws(()=>evaluate(changed,now,{baseline:fixtureBaseline(full)}),error('CM49_MANIFEST_PIN_MISMATCH'));
});
test('canonical identity drift and exception-partition or count drift are detected',()=>{
 assert.throws(()=>evaluate(full,now,{baseline:{...fixtureBaseline(full),identity_sha256:'0'.repeat(64)}}),error('CANONICAL_IDENTITY_PIN_MISMATCH'));
 assert.throws(()=>evaluate(full,now,{baseline:{...fixtureBaseline(full),published_claims:735}}),error('CM49_BASELINE_COUNT_MISMATCH'));
 assert.throws(()=>evaluate(full,now,{baseline:{...fixtureBaseline(full),exception_keys:[]}}),error('CM49_EXCEPTION_PARTITION_MISMATCH'));
});
test('future evidence and duplicate approved claims are rejected by the runtime validator',()=>{
 for(const rows of [[fixtureRecord(first,specialties[0],offset(now,1))],[full.records[0],full.records[0]]]){
  const m=qual.makeManifest(rows);assert.throws(()=>evaluate(m),error('QUALIFICATION_MANIFEST_INVALID'));
 }
});
test('disagreement with runtime active evidence fails closed',()=>{
 const wrong={...qual,validateManifest:(...args)=>{const v=qual.validateManifest(...args);return {...v,records:v.records.slice(1),expired:v.expired+1};}};
 assert.throws(()=>evaluate(full,now,{qual:wrong}),error('FRESHNESS_SEMANTICS_MISMATCH'));
});
test('isolated full repository run is read-only and verifies all fixed inputs',async t=>{
 const f=isolated(t),before=f.inventory();
 const r=await runMonitor({root:f.root,asOf:now,baseline:fixtureBaseline(full)});
 assertSafe(r);assert.equal(r.exit_code,0);assert.equal(r.integrity.inputs_unchanged_during_run,true);
 assert.equal(r.integrity.files_checked,dependencies.length+1);
 assert.deepEqual(f.inventory(),before);
});
test('normalized BOM and CRLF source modules remain compatible with Windows checkout',async t=>{
 const f=isolated(t);
 for(const rel of sourceFiles){const p=path.join(f.root,rel);fs.writeFileSync(p,'\uFEFF'+fs.readFileSync(p,'utf8').replace(/^\uFEFF/,'').replace(/\r?\n/g,'\r\n'));}
 const before=f.inventory();const r=await runMonitor({root:f.root,asOf:now,baseline:fixtureBaseline(full)});
 assert.equal(r.exit_code,0);assert.deepEqual(f.inventory(),before);
});
test('actual locked production CLI refuses synthetic unapproved manifest and returns sanitized failure JSON',t=>{
 const f=isolated(t),before=f.inventory(),r=f.run();
 assert.equal(r.exit,1);assert.equal(r.report.code,'CM49_MANIFEST_PIN_MISMATCH');assert.equal(r.report.ok,false);
 assert.equal(r.report.inventory,null);assert.equal(r.report.freshness,null);assertSafe(r.report);assert.deepEqual(f.inventory(),before);
});
test('CLI rejects flags that could imply date, baseline, write, output or network overrides',t=>{
 const f=isolated(t);
 for(const args of [['--as-of=2026-12-27'],['--baseline=other.json'],['--apply'],['--output=secret.json'],['--refresh'],['--details','--details']]){
  const r=f.run(args);assert.equal(r.exit,1);assert.equal(r.report.code,'INVALID_MONITOR_ARGUMENT');assertSafe(r.report);
 }
});
test('isolated CLI fixture exercises health, warning and expiry exits with synthetic checksum only',t=>{
 for(const [age,exit,status] of [[0,0,'healthy'],[300,2,'renewal_warning'],[366,3,'expired_evidence']]){
  const m=fullManifest(offset(now,-age)),f=isolated(t,m);
  // Test-only CLI copy with the synthetic fixture checksum; never ship or install this copy.
  const script=path.join(f.root,'synthetic-cli.mjs');
  fs.writeFileSync(script,fs.readFileSync(cli,'utf8').replace(BASELINE.manifest_sha256,m.content_sha256).replace('commit:"0c42cd6"','commit:"synthetic-fixture"'));
  const before=f.inventory(),r=f.run(['--details'],script);
  assert.equal(r.exit,exit);assert.equal(r.report.status,status);assert.equal(r.report.exit_code,exit);assertSafe(r.report);
  assert.deepEqual(f.inventory(),before);
 }
});
test('changed executable is rejected before it can execute',t=>{
 const f=isolated(t),p=path.join(f.root,sourceFiles[2]);
 fs.appendFileSync(p,'\nthrow Error("SECRET DO NOT PRINT");\n');
 const before=f.inventory(),r=f.run();
 assert.equal(r.exit,1);assert.equal(r.report.code,'CM3_SOURCE_PIN_MISMATCH');
 assert(!JSON.stringify(r.report).includes('SECRET'));assert.deepEqual(f.inventory(),before);
});
test('changed canonical config or seed inventory fails integrity validation',t=>{
 const f=isolated(t),p=path.join(f.root,configPath),raw=fs.readFileSync(p,'utf8');
 fs.writeFileSync(p,JSON.stringify({...JSON.parse(raw.replace(/^\uFEFF/,'')),expected_total:999}));
 assert.equal(f.run().report.code,'CANONICAL_CONFIG_PIN_MISMATCH');fs.writeFileSync(p,raw);
 const seed=path.join(f.root,'data',config.manifests[0].file),m=JSON.parse(fs.readFileSync(seed,'utf8'));
 m.profiles[0].name='Changed synthetic name';fs.writeFileSync(seed,JSON.stringify(m));
 assert.equal(f.run().report.code,'CANONICAL_BASELINE_INVALID');
});
test('an existing CM.4 publication lock causes a non-mutating monitor failure',t=>{
 const f=isolated(t),lock=path.join(f.root,'data','.cm4-publication.lock');fs.writeFileSync(lock,'test lock');
 const before=f.inventory(),r=f.run();assert.equal(r.exit,1);assert.equal(r.report.code,'PUBLICATION_IN_PROGRESS');assert.deepEqual(f.inventory(),before);
});
test('missing, malformed and oversized qualification files fail without leaking raw input',t=>{
 const f=isolated(t);
 fs.writeFileSync(f.p,'{SECRET_TEST_INPUT');let r=f.run();
 assert.equal(r.report.code,'QUALIFICATION_MANIFEST_JSON_INVALID');assert(!JSON.stringify(r.report).includes('SECRET_TEST_INPUT'));
 fs.writeFileSync(f.p,Buffer.alloc(5_000_001));assert.equal(f.run().report.code,'UNSAFE_OR_OVERSIZED_MONITOR_FILE');
 fs.unlinkSync(f.p);assert.equal(f.run().report.code,'MONITOR_INPUT_UNAVAILABLE');
});
test('symlinked manifest is rejected when symlinks are available',t=>{
 const f=isolated(t),outside=path.join(f.root,'target.json');fs.renameSync(f.p,outside);
 try{fs.symlinkSync(outside,f.p,'file');}catch(e){if(['EPERM','EACCES','ENOTSUP'].includes(e.code)){t.skip('symlink creation unavailable on this platform');return;}throw e;}
 assert.equal(f.run().report.code,'UNSAFE_OR_OVERSIZED_MONITOR_FILE');
});
