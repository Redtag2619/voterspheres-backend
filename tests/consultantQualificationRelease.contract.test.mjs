import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {runMonitor} from '../scripts/consultant-qualifications/monitorFreshness.mjs';
import {execute} from '../scripts/consultant-qualifications/monitorSources.mjs';
import {classify,parseArgs,run} from '../scripts/consultant-qualifications/runSourceMonitorCron.mjs';
import {makePlan,digest} from '../scripts/consultant-qualifications/sourceAvailabilityCore.mjs';
const root=fileURLToPath(new URL('../',import.meta.url)),dir=path.join(root,'scripts','consultant-qualifications');
const sha=b=>createHash('sha256').update(b).digest('hex');
const read=p=>JSON.parse(fs.readFileSync(path.join(root,p),'utf8').replace(/^\uFEFF/,''));
const manifest=read('data/consultantQualifications.json'),registry=read('scripts/consultant-qualifications/sourceExceptions.json');
const PIN='1a83652a39ee3aa5784f718d690b181e77f3e0e6298f179271dddc05b6d00b66';
const asOf='2026-12-28';
const pack=r=>({status:r.exit_code,stdout:JSON.stringify(r),stderr:'',signal:null});
function transport(status=200,slow=false){
 let t=0,calls=0;
 return {clock:()=>t,sleep:async x=>{t+=x;},resolveA:async()=>{if(slow)t+=12000;return ['93.184.216.34'];},
  send:async()=>{calls++;return {status};},calls:()=>calls};
}
test('actual CM.5.4 reviewed manifest reconciles 736 records and exactly 300 firms',async()=>{
 assert.equal(manifest.content_sha256,PIN);assert.equal(digest({schema:manifest.schema,records:manifest.records}),PIN);
 assert.equal(manifest.records.length,736);assert.equal(new Set(manifest.records.map(r=>r.claim.directory_key)).size,300);
 assert.equal(new Set(manifest.records.map(r=>r.claim.source_url)).size,319);
 assert.deepEqual(registry.exceptions.map(r=>r.directory_key).sort(),['directory:web:brightlinecomms.com','directory:web:jtdstrategies.com','directory:web:mhbmedia.com','directory:web:screenstrategiesmedia.com','directory:web:sweeneycampaigns.com']);
 const before=sha(fs.readFileSync(path.join(root,'data/consultantQualifications.json')));
 const r=await runMonitor({root,asOf});
 assert.equal(r.status,'healthy');assert.equal(r.inventory.active_claims,736);assert.equal(r.inventory.active_documented_firms,300);
 assert.equal(r.inventory.active_documentation_pct,98.36);assert.equal(r.inventory.expired_claims,0);assert.equal(r.source_network_requests,0);
 assert.equal(sha(fs.readFileSync(path.join(root,'data/consultantQualifications.json'))),before);
});
test('actual approved source inventory rotates over 16 days and all five exceptions over 5 days',()=>{
 const found=[],holds=[],claims=[];
 for(let i=0;i<16;i++){
  const asOf=new Date(Date.parse('2026-12-27')+86400000*i).toISOString().slice(0,10);
  const r=makePlan({manifest,registry,asOf});
  assert.equal(r.selected_targets,i===15?5:22);
  for(const t of r.targets)if(t.source_group==='approved_evidence'){found.push(t.source_url);claims.push(...t.claim_ids);}else if(i<5)holds.push(t.directory_keys[0]);
 }
 assert.equal(found.length,319);assert.equal(new Set(found).size,319);
 assert.equal(claims.length,736);assert.equal(new Set(claims).size,736);
 assert.equal(holds.length,5);assert.equal(new Set(holds).size,5);
});
test('actual R3 source and cron preview is read-only; production pin and five exceptions reconcile',async()=>{
 const r=await execute({args:['--preview','--exceptions-only'],root,asOf});
 assert.equal(r.exit_code,0);assert.equal(r.plan.selected_targets,5);assert.equal(r.dns_queries,0);assert.equal(r.source_network_requests,0);
 const p=spawnSync(process.execPath,[path.join(dir,'runSourceMonitorCron.mjs'),'--preview'],{cwd:root,encoding:'utf8',timeout:30000,windowsHide:true});
 assert.equal(p.error,undefined);assert.equal(p.status,0,p.stdout);const c=JSON.parse(p.stdout);
 assert.equal(c.status,'cron_preview_ready');assert.equal(c.report.source_network_requests,0);assert.equal(c.report.baseline.manifest_sha256,PIN);
});
test('R3 cron maps only structurally consistent live transport exits 0, 2, 3 to successful or advisory cron completion',async()=>{
 for(const [status,slow,exit,wrapper] of [[200,false,0,'cron_source_checks_completed'],[500,false,2,'cron_transport_attention'],[200,true,3,'cron_transport_partial']]){
  const r=await execute({args:['--live'],root,asOf,transport:transport(status,slow)});
  assert.equal(r.exit_code,exit,r.status);const c=classify(pack(r),'live');
  assert.equal(c.status,wrapper,JSON.stringify(c));assert.equal(c.exit_code,0);assert.equal(c.underlying_exit_code,exit);assert.equal(c.advisory,exit!==0);
  assert.equal(c.report.run.exit_code,exit);assert.equal(c.report.automatic_approvals,0);
  assert.equal(c.report.authorization_to_deploy,false);
 }
});
test('cron fails for child failure, malformed report, mismatched build/pin/code/mode, missing integrity and wrong counts',async()=>{
 const good=await execute({args:['--live'],root,asOf,transport:transport()});
 for(const v of [{status:1,stdout:'{}'},{status:0,stdout:'not-json'},{status:0,stdout:JSON.stringify(good),signal:'SIGKILL'},{status:0,stdout:JSON.stringify(good),stderr:'error'}])
  assert.equal(classify(v,'live').exit_code,1);
 for(const change of [
  r=>r.build='CM52-SOURCE-AVAILABILITY-MONITOR-2',r=>r.baseline.manifest_sha256='0'.repeat(64),r=>r.exit_code=2,
  r=>r.mode='offline_preview',r=>r.integrity.postflight_validated=false,r=>r.run.results.pop(),r=>r.source_network_requests=999,
  r=>r.run.targets_not_completed=1,r=>r.authorization_to_deploy=true,r=>r.plan.approved_source_urls=315
 ]){
  const r=structuredClone(good);change(r);assert.equal(classify(pack(r),'live').exit_code,1);
 }
 assert.equal(classify(pack(good),'preview').exit_code,1);
});
test('cron refuses arbitrary arguments and fails before invoking the monitor without a valid repository',()=>{
 assert.equal(parseArgs([]),'preview');assert.equal(parseArgs(['--live']),'live');
 for(const args of [['--live','--exceptions-only'],['--url=https://example.org'],['--as-of=2026-12-28'],['--live','--live']])
  assert.throws(()=>parseArgs(args),{code:'INVALID_CRON_ARGUMENT'});
 let called=0;const fail=run(['--live'],{root:path.join(root,'tests'),spawn:()=>{called++;}});
 assert.equal(fail.exit_code,1);assert.equal(called,0);
});
