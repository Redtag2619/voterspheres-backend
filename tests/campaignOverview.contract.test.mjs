import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const source=fs.readFileSync(new URL('../services/campaignOverview.service.js',import.meta.url),'utf8');
const mod=await import('data:text/javascript;base64,'+Buffer.from(source.replace('import { pool } from "../db/pool.js";','const pool = null;')).toString('base64'));
function database({workspace={id:7,name:'Campaign A',cycle:2026},failSource='',tasks=[],signals=[],activity=[],reports=[]}={}) {
 const calls=[];let released=false;
 return {calls,get released(){return released;},async connect(){return {async query(sql,args){calls.push({sql,args});if(sql.startsWith('SELECT id,name'))return {rows:workspace?[workspace]:[]};
   const collection=sql.includes('operational_tasks t')?'tasks':sql.includes('political_signals s')?'signals':sql.includes('campaign_crm_activities a')?'activity':sql.includes('intelligence_reports r')?'reports':null;
   if(collection===failSource)throw Error('private database detail');
   return {rows:collection?({tasks,signals,activity,reports}[collection]).map(record=>({record})):[]};},release(){released=true;}};}};
}
test('invalid and missing tenant/workspace scopes do not acquire a connection',async()=>{
 let calls=0;const db={connect(){calls++;throw Error('must not connect');}};
 await assert.rejects(mod.getCampaignOverview({user:{},workspaceId:7},db),e=>e.statusCode===403);
 for(const id of [null,'','0','-1','1 OR 1=1','7x',[],{},'9007199254740992'])await assert.rejects(mod.getCampaignOverview({user:{firm_id:2},workspaceId:id},db),e=>e.statusCode===400);
 assert.equal(calls,0);
});
test('foreign workspace stops before reading any optional data and releases transaction',async()=>{
 const db=database({workspace:null});await assert.rejects(mod.getCampaignOverview({user:{firm_id:2},workspaceId:99},db),e=>e.statusCode===404);
 assert.deepEqual(db.calls.find(c=>c.sql.startsWith('SELECT')).args,['99','2']);assert.equal(db.calls.filter(c=>c.sql.includes('AS record')).length,0);assert.equal(db.calls.at(-1).sql,'ROLLBACK');assert.ok(db.released);
});
test('all source queries bind the requested firm and exact workspace; no state or unassigned fallback',async()=>{
 const db=database();const result=await mod.getCampaignOverview({user:{firm_id:2},workspaceId:7},db);
 assert.equal(result.workspace.id,'7');assert.equal(db.calls[0].sql,'BEGIN READ ONLY');
 const reads=db.calls.filter(c=>c.sql.includes('AS record'));assert.equal(reads.length,4);
 for(const c of reads){assert.deepEqual(c.args,['2','7']);assert.match(c.sql,/workspace_id=\$2/);assert.doesNotMatch(c.sql,/workspace_id IS NULL|state\s*=/i);assert.match(c.sql,/LIMIT (51|1)\b/);}
 assert.match(reads.find(c=>c.sql.includes('political_signals')).sql,/EXISTS\(SELECT 1 FROM workspaces/);
 assert.doesNotMatch(source,/INSERT INTO|CREATE TABLE|UPDATE .*SET|DELETE FROM/);assert.equal(db.calls.at(-1).sql,'COMMIT');assert.ok(db.released);
});
test('failed source is unavailable rather than zero and other sections survive',async()=>{
 const db=database({failSource:'signals',tasks:[{id:10,title:'Call client',status:'open'}],reports:[{id:22,title:'Latest',workspace_id:7}]});
 const r=await mod.getCampaignOverview({user:{firmId:2},workspaceId:7},db);
 assert.equal(r.collections.signals.status,'unavailable');assert.equal(r.collections.signals.loaded,null);assert.equal(r.collections.tasks.loaded,1);assert.equal(r.latest_report.id,'22');assert.ok(db.calls.some(c=>c.sql==='ROLLBACK TO SAVEPOINT overview_source'));assert.doesNotMatch(JSON.stringify(r),/private database/);
});
test('empty sources, terminal task exclusions and bounded source coverage are explicit',async()=>{
 const db=database({signals:Array.from({length:51},(_,i)=>({id:i+1,title:'Record'}))});const r=await mod.getCampaignOverview({user:{firm_id:2},workspaceId:7},db);
 assert.equal(r.signals.length,50);assert.equal(r.collections.signals.truncated,true);assert.equal(r.collections.tasks.loaded,0);assert.equal(r.latest_report,null);
 const sql=db.calls.find(c=>c.sql.includes('operational_tasks t')).sql;for(const status of ['completed','cancelled','canceled','closed','archived'])assert.ok(sql.includes("'"+status+"'"));
});
test('safe sources and exact long source identifiers survive without raw payload exposure',async()=>{
 const db=database({signals:[{id:'4081120261572013393',title:'Filing',url:'javascript:alert(1)',metadata:{image_number:'202610199916201337',secret:'never return'}}],tasks:[{id:1,title:'Task',source_url:'https://user:pass@example.com'}]});
 const r=await mod.getCampaignOverview({user:{firm_id:2},workspaceId:7},db);assert.equal(r.signals[0].id,'4081120261572013393');assert.equal(r.signals[0].source_url,null);assert.equal(r.open_tasks[0].source_url,null);assert.equal(r.signals[0].filing_url,'https://docquery.fec.gov/cgi-bin/fecimg/?202610199916201337');assert.doesNotMatch(JSON.stringify(r),/never return|user:pass/);
});
test('recorded changes use actual timestamps; undated records stay in detail sections',async()=>{
 const db=database({tasks:[{id:1,title:'Old',created_at:'2026-12-01T12:00:00Z',updated_at:'2026-12-10T12:00:00Z'},{id:2,title:'Undated'}],signals:[{id:3,title:'New',created_at:'2026-12-11T12:00:00Z'}]});const r=await mod.getCampaignOverview({user:{firm_id:2},workspaceId:7},db);
 assert.deepEqual(r.changes.map(c=>c.title),['New','Old']);assert.equal(r.open_tasks.length,2);assert.equal(r.changes[1].anchor,'task-1');assert.match(r.coverage,/not a before\/after/);
});
test('overview route requires existing auth and suppresses internal errors',()=>{
 const route=fs.readFileSync(new URL('../routes/executiveWorkspace.routes.js',import.meta.url),'utf8');assert.match(route,/router.get\("\/campaign-overview", requireAuth/);assert.match(route,/private, no-store/);assert.match(route,/status === 500 \? "Unable to load campaign overview/);
});
test('calendar due dates remain calendar dates and signal observation dates are retained',async()=>{
 const db=database({tasks:[{id:1,due_date:'2026-12-12'}],signals:[{id:2,observed_at:'2026-12-11T12:00:00Z',created_at:'2026-12-01T12:00:00Z'}]});const r=await mod.getCampaignOverview({user:{firm_id:2},workspaceId:7},db);assert.equal(r.open_tasks[0].due_date,'2026-12-12');assert.equal(r.signals[0].created_at,'2026-12-11T12:00:00.000Z');
});
test('exact task lookup retains firm and workspace predicates and rejects malformed identifiers',async()=>{
 const text=fs.readFileSync(new URL('../routes/tasks.routes.js',import.meta.url),'utf8');const start=text.indexOf('router.get("/", async (req, res) => {')+'router.get("/", async (req, res) => {'.length;const end=text.indexOf('\n});',start);const reads=[];
 const invoke=new Function('req','res','pool','text','firmIdFromRequest','ensureTaskCollaborationTables','return (async()=>{'+text.slice(start,end)+'})()');
 const pool={async query(sql,args){reads.push({sql,args});return {rows:[]};}};
 async function call(query,user={firm_id:2}){const response={code:200,status(code){this.code=code;return this;},json(body){this.body=body;return this;}};await invoke({query,user},response,pool,v=>String(v??'').trim(),r=>r.user?.firm_id||null,async()=>{});return response;}
 assert.equal((await call({workspace_id:'7',task_id:'19'})).code,200);assert.equal(reads[0].args[5],'2');assert.equal(reads[0].args[6],'7');assert.equal(reads[0].args[7],'19');assert.match(reads[0].sql,/id::text = \$8/);
 const before=reads.length;assert.equal((await call({task_id:'19 OR 1=1'})).code,400);assert.equal((await call({task_id:'19'},{})).code,403);assert.equal(reads.length,before);
 await call({});assert.equal(reads.at(-1).args[7],'');
});
test('campaign report listing scopes before LIMIT and checks ownership before any schema work',async()=>{
 const text=fs.readFileSync(new URL('../services/intelligenceReports.service.js',import.meta.url),'utf8');const start=text.indexOf('export async function listIntelligenceReports('),end=text.indexOf('export async function getIntelligenceReport(',start);const events=[];let owned=true;
 const list=new Function('getFirmId','assertOwnedWorkspace','ensureIntelligenceReportsTable','pool',text.slice(start,end).replace('export async function','async function')+'; return listIntelligenceReports;')(u=>u.firm_id,async()=>{events.push('ownership');return owned;},async()=>events.push('schema'),{async query(sql,args){events.push({sql,args});return {rows:[]};}});
 await list({user:{firm_id:2},workspaceId:'7'});assert.equal(events[0],'ownership');assert.equal(events[1],'schema');assert.deepEqual(events[2].args,[2,50,7]);assert.match(events[2].sql,/workspace_id = \$3/);
 events.length=0;owned=false;await assert.rejects(list({user:{firm_id:2},workspaceId:'8'}),e=>e.statusCode===404);assert.deepEqual(events,['ownership']);
 events.length=0;await assert.rejects(list({user:{},workspaceId:'7'}),e=>e.statusCode===403);assert.equal(events.length,0);
});
