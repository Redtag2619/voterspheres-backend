import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as helpers from '../services/opportunityWorkflow.js';
import * as stageHelpers from '../services/opportunityStageNotes.js';

const code=fs.readFileSync(new URL('../services/opportunityWorkflow.service.js',import.meta.url),'utf8');
async function load(db){
  globalThis.__opportunityDeps={pool:db,getDirectMailDirectory:()=>({results:[]}),getSharedConsultantEvidence:()=>({scope_status:'available',snapshot_sha256:'saved',records:[],total_provider_versions:0}),...helpers,...stageHelpers};
  const replaced=code.replace(/import\s*\{([^}]+)\}\s*from\s*['"][^'"]+['"];?/g,(_,names)=>`const {${names}}=globalThis.__opportunityDeps;`);
  return (await import('data:text/javascript;base64,'+Buffer.from(replaced+'\n//'+Math.random()).toString('base64'))).createOpportunityWorkflow(db);
}
const user={id:2,firm_id:7,role:'member'},other={id:3,firm_id:8,role:'member'};
function storage(){
  let deals=[],links=[],tasks=[];const calls=[];
  const users=[{id:2,firm_id:7,is_active:true},{id:3,firm_id:8,is_active:true},{id:4,firm_id:7,is_active:true}];
  const source={id:10,name:'Reported Campaign',full_name:'Reported Campaign',election_year:2026,campaign_committee_id:'C00000001',fec_candidate_id:'H6TX00001',contact_email:'source@example.org',source:'fec',state:'TX',notes:'DO NOT COPY INTERNAL NOTES'};
  let failTasks=false,failNotes=false;
  const query=async(sql,p=[])=>{
    const q=sql.replace(/\s+/g,' ').trim();calls.push({q,p});
    let rows=[];
    if(/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL|SELECT pg_advisory)/.test(q))return {rows:[]};
    if(q==='SELECT * FROM candidates WHERE id=$1') rows=Number(p[0])===source.id?[{...source}]:[];
    else if(q.startsWith('SELECT * FROM candidate_profiles'))rows=[{candidate_id:10,email:'profile@example.org',internal_notes:'PRIVATE'}];
    else if(q.startsWith('SELECT * FROM consultants')||q.startsWith('SELECT * FROM vendors'))rows=Number(p[0])===10?[{...source,name:'Reported Firm'}]:[];
    else if(q.startsWith('SELECT id FROM users')) rows=users.filter(u=>u.id===p[0]&&u.firm_id===p[1]&&u.is_active);
    else if(q.startsWith('SELECT id FROM workspaces'))rows=p[0]===1&&p[1]===7?[{id:1}]:[];
    else if(q.startsWith('SELECT id,first_name'))rows=users.filter(u=>u.firm_id===p[0]);
    else if(q.startsWith('SELECT id,name FROM workspaces'))rows=p[0]===7?[{id:1,name:'Campaign'}]:[];
    else if(q.startsWith('SELECT deal_id FROM opportunity_entity_links'))rows=links.filter(l=>l.firm_id===p[0]&&l.entity_kind===p[1]&&l.entity_key===p[2]);
    else if(q.startsWith('INSERT INTO revenue_pipeline_deals')){const row={id:deals.length+1,firm_id:p[0],title:p[1],organization:p[2],contact_name:p[3],email:p[4],phone:p[5],state:p[6],office:p[7],party:p[8],stage:p[9],value:null,probability:null,next_step:p[10],notes:p[11],candidate_id:p[12]};deals.push(row);rows=[row];}
    else if(q.startsWith('INSERT INTO opportunity_entity_links')){links.push({deal_id:p[0],firm_id:p[1],entity_kind:p[2],entity_key:p[3],owner_user_id:p[4],workspace_id:p[5],created_by_user_id:p[6],reviewed_source:JSON.parse(p[7]),stage_notes:JSON.parse(p[8]||'{}'),revision:1});}
    else if(q.startsWith('SELECT l.*'))rows=links.filter(l=>l.deal_id===p[0]&&l.firm_id===p[1]).map(l=>({...l,...deals.find(d=>d.id===l.deal_id&&d.firm_id===l.firm_id)}));
    else if(q.startsWith('SELECT d.id,d.title'))rows=links.filter(l=>l.firm_id===p[0]).map(l=>({...l,...deals.find(d=>d.id===l.deal_id)}));
    else if(q.startsWith('UPDATE revenue_pipeline_deals')){const d=deals.find(d=>d.id===p[4]&&d.firm_id===p[5]);assert(d);Object.assign(d,{title:p[0],stage:p[1],notes:p[2],next_step:p[3]});}
    else if(q.startsWith('UPDATE opportunity_entity_links')){if(failNotes)throw Error('stage storage unavailable');const l=links.find(l=>l.deal_id===p[2]&&l.firm_id===p[3]);assert(l);Object.assign(l,{owner_user_id:p[0],reviewed_source:JSON.parse(p[1]),stage_notes:JSON.parse(p[4]),revision:l.revision+1});}
    else if(q.startsWith('SELECT id FROM public.tasks'))rows=tasks.filter(t=>t.firm_id===p[0]&&t.metadata.opportunity_request_id===p[1]&&t.metadata.opportunity_id===p[2]);
    else if(q.startsWith('SELECT id,title,status,priority,workspace_id FROM public.tasks')){if(failTasks)throw Error('source unavailable');rows=tasks.filter(t=>t.firm_id===p[0]&&t.metadata.opportunity_id===p[1]);}
    else if(q.startsWith('INSERT INTO public.tasks')){const t={id:tasks.length+1,title:p[0],assigned_to_user_id:p[2],firm_id:p[4],workspace_id:p[5],metadata:JSON.parse(p[6]),status:'open',priority:'medium'};tasks.push(t);rows=[t];}
    else throw Error('Unhandled SQL: '+q);
    return {rows:structuredClone(rows)};
  };
  const db={query,connect:async()=>{let snapshot;return {query:async(q,p)=>{if(q==='BEGIN')snapshot=structuredClone({deals,links,tasks});if(q==='ROLLBACK'&&snapshot){deals=snapshot.deals;links=snapshot.links;tasks=snapshot.tasks;}return query(q,p);},release(){}};}};
  return {db,source,calls,users,setFailTasks(v){failTasks=v;},setFailNotes(v){failNotes=v;},get deals(){return deals;},get links(){return links;},get tasks(){return tasks;}};
}
async function fixture(){const state=storage(),service=await load(state.db),preview=await service.preview(user,{kind:'candidate',key:'10'});return {state,service,preview,create:payload=>service.create(user,{kind:'candidate',key:'10',source_hash:preview.hash,...payload})};}
test('source references reject synthetic IDs and SQL fragments before reads; private notes are excluded',async()=>{
  const {state,service,preview}=await fixture();const before=state.calls.length;
  await assert.rejects(service.preview(user,{kind:'vendor',key:'baseline-TX'}),e=>e.statusCode===400);
  await assert.rejects(service.preview(user,{kind:'candidates;DROP TABLE users',key:'10'}),e=>e.statusCode===400);
  assert.equal(state.calls.length,before);assert(!JSON.stringify(preview).includes('PRIVATE'));assert(!JSON.stringify(preview).includes('DO NOT COPY'));assert.equal(preview.fields['profile.email'],'profile@example.org');assert.equal(preview.reference.key,'10');
});
test('create resolves server-side contacts and preserves the exact candidate/cycle without invented value',async()=>{
  const {create,state}=await fixture();const result=await create({notes:'Team notes',next_step:'Call campaign',workspace_id:1,firm_id:8,email:'spoof@example.org'});
  assert.equal(result.deal_id,1);assert.equal(state.deals[0].firm_id,7);assert.equal(state.deals[0].email,'profile@example.org');assert.equal(state.deals[0].value,null);assert.equal(state.deals[0].probability,null);assert.equal(state.links[0].reviewed_source.fields.election_year,2026);assert.equal(state.deals[0].notes,'Team notes');assert.equal(state.links[0].owner_user_id,2);
});
test('duplicate create opens the existing opportunity and never replaces owner edits',async()=>{
  const {create,service,state}=await fixture();await create({notes:'Keep me'});await service.update(user,1,{revision:1,stage_notes_version:1,stage:'proposal',notes:'Owner notes'});const again=await create({notes:'Replace',owner_user_id:3});assert(again.existing);assert.equal(state.deals.length,1);assert.equal(state.deals[0].notes,'Owner notes');assert.equal(state.deals[0].stage,'proposal');
});
test('foreign owner and workspace are rejected; stale source rolls back without a deal',async()=>{
  const {create,state}=await fixture();await assert.rejects(create({owner_user_id:3}),e=>e.statusCode===400);await assert.rejects(create({workspace_id:9}),e=>e.statusCode===404);state.source.contact_email='changed@example.org';await assert.rejects(create({}),e=>e.statusCode===409);assert.equal(state.deals.length,0);assert.equal(state.links.length,0);
});
test('another firm cannot list, read, edit or task the opportunity; peers can read but cannot edit',async()=>{
  const {create,service}=await fixture();await create({});assert.deepEqual((await service.list(other)).opportunities,[]);
  for(const action of [()=>service.get(other,1),()=>service.update(other,1,{revision:1}),()=>service.createTask(other,1,{title:'test',request_id:'abcdefghijklmnop'})])await assert.rejects(action(),e=>e.statusCode===404);
  assert.equal((await service.get({id:4,firm_id:7},1)).can_edit,false);
  await assert.rejects(service.update({id:4,firm_id:7},1,{revision:1}),e=>e.statusCode===403);
});
test('source review exposes changed fields and retains notes/stage; stale edits and stale review hashes fail',async()=>{
  const {create,service,state}=await fixture();await create({notes:'Owner note',next_step:'Follow up',stage:'qualified'});
  state.source.phone='555-0100';const latest=await service.get(user,1);assert(latest.changes.some(c=>c.field==='phone'));assert.equal(state.deals[0].notes,'Owner note');
  await assert.rejects(service.update(user,1,{revision:1,review_source_hash:'stale'}),e=>e.statusCode===409);
  await service.update(user,1,{revision:1,review_source_hash:latest.current_source.hash});
  const reviewed=await service.get(user,1);assert.equal(reviewed.changes.length,0);assert.equal(reviewed.opportunity.notes,'Owner note');assert.equal(reviewed.opportunity.stage,'qualified');
  await assert.rejects(service.update(user,1,{revision:1,notes:'Overwrite'}),e=>e.statusCode===409);assert.equal(state.deals[0].notes,'Owner note');
});
test('ownership transfer is same-firm and immediately removes the old owner edit access',async()=>{
  const {create,service}=await fixture();await create({});await service.update(user,1,{revision:1,owner_user_id:4});await assert.rejects(service.update(user,1,{revision:2}),e=>e.statusCode===403);await service.update({...user,role:'admin'},1,{revision:2,owner_user_id:2});assert((await service.get(user,1)).can_edit);
});
test('follow-up writes one existing operational task per retry ID and retains opportunity/workspace/owner IDs',async()=>{
  const {create,service,state}=await fixture();await create({workspace_id:1,next_step:'Call'});const input={title:'Call',request_id:'01234567-89abcdef'};const a=await service.createTask(user,1,input),b=await service.createTask(user,1,input);assert.equal(a.task_id,b.task_id);assert(b.existing);assert.equal(state.tasks.length,1);assert.equal(state.tasks[0].firm_id,7);assert.equal(state.tasks[0].workspace_id,1);assert.equal(state.tasks[0].metadata.opportunity_id,'1');assert.equal(state.tasks[0].assigned_to_user_id,'2');assert.equal((await service.get(user,1)).tasks.length,1);
});
test('missing source remains distinct from empty; task read failures are not converted to zero tasks',async()=>{
  const {create,service,state}=await fixture();await create({});state.source.id=999;const result=await service.get(user,1);assert.equal(result.source_status,'removed');assert.equal(result.current_source,null);assert(result.opportunity.reviewed_source);state.setFailTasks(true);await assert.rejects(service.get(user,1),/source unavailable/);
});
test('request path has no schema writes; migration and legacy mutation guard preserve the linked-owner boundary',()=>{
  assert.doesNotMatch(code,/CREATE TABLE|CREATE INDEX|ALTER TABLE/);
  const legacy=fs.readFileSync(new URL('../services/revenuePipeline.service.js',import.meta.url),'utf8');assert.equal((legacy.match(/SELECT deal_id FROM opportunity_entity_links/g)||[]).length,2);assert.match(legacy,/WHERE deal_id=\$1 AND firm_id=\$2/);
  const migration=fs.readFileSync(new URL('../db/migrations/20261212_opportunity_workflow.sql',import.meta.url),'utf8');assert.match(migration,/FOREIGN KEY\(firm_id,deal_id\)/);assert.match(migration,/UNIQUE\(firm_id,entity_kind,entity_key\)/);assert.doesNotMatch(migration,/DELETE FROM|UPDATE candidates|UPDATE consultants|UPDATE vendors/);
});

test('stage transitions persist separate notes, blank new stages and restore prior-stage information after reload',async()=>{
 const {create,service,state}=await fixture();await create({notes:'Lead research',next_step:'First contact'});
 await service.update(user,1,{revision:1,stage_notes_version:1,stage:'prospect'});
 let saved=await service.get(user,1);assert.equal(saved.opportunity.notes,'');assert.equal(saved.opportunity.next_step,'');
 assert.deepEqual(saved.opportunity.stage_notes.lead,{notes:'Lead research',next_step:'First contact'});
 await service.update(user,1,{revision:2,notes:'Prospect discovery',next_step:'Schedule meeting'});
 await service.update(user,1,{revision:3,stage_notes_version:1,stage:'lead'});
 saved=await service.get(user,1);assert.equal(saved.opportunity.notes,'Lead research');assert.equal(saved.opportunity.next_step,'First contact');
 assert.equal(saved.opportunity.stage_notes.prospect.notes,'Prospect discovery');assert.equal(saved.stage_notes_version,1);
 assert.equal(state.links[0].stage_notes.prospect.next_step,'Schedule meeting');
});
test('legacy rows keep current notes without inventing earlier history, and old clients cannot change stage',async()=>{
 const {create,service,state}=await fixture();await create({stage:'qualified',notes:'Existing notes',next_step:'Existing next'});
 state.links[0].stage_notes={};
 const saved=await service.get(user,1);assert.deepEqual(Object.keys(saved.opportunity.stage_notes),['qualified']);
 await assert.rejects(service.update(user,1,{revision:1,stage:'proposal',notes:'Existing notes'}),e=>e.statusCode===409);
 assert.equal(state.deals[0].stage,'qualified');assert.equal(state.deals[0].notes,'Existing notes');
});
test('stage-map updates remain revision-checked, validated and isolated to the authenticated firm',async()=>{
 const {create,service,state}=await fixture();await create({notes:'Keep'});
 const payload={revision:1,stage_notes_version:1,stage:'prospect',notes:'New',stage_notes:{lead:{notes:'Edited Lead draft',next_step:'Call'}}};
 await assert.rejects(service.update(other,1,payload),e=>e.statusCode===404);
 await assert.rejects(service.update({id:4,firm_id:7},1,payload),e=>e.statusCode===403);
 await service.update(user,1,payload);
 await assert.rejects(service.update(user,1,{...payload,notes:'Stale'}),e=>e.statusCode===409);
 assert.equal(state.links[0].stage_notes.lead.notes,'Edited Lead draft');assert.equal(state.deals[0].notes,'New');
 for(const stage_notes of [{bogus:{notes:'x'}},{lead:{notes:'x'.repeat(20001)}},{lead:{notes:'x',firm_id:8}},[]]){
  await assert.rejects(service.update(user,1,{revision:2,stage_notes_version:1,stage_notes}),e=>e.statusCode===400);
 }
 assert.equal(state.links[0].revision,2);assert.equal(state.deals[0].notes,'New');
});
test('stage-specific next steps feed new tasks while previous tasks stay intact',async()=>{
 const {create,service,state}=await fixture();await create({next_step:'Lead call'});
 await service.createTask(user,1,{request_id:'lead-task-0123456789'});
 await service.update(user,1,{revision:1,stage_notes_version:1,stage:'prospect'});
 await assert.rejects(service.createTask(user,1,{request_id:'prospect-task-0123456789'}),e=>e.statusCode===400);
 await service.update(user,1,{revision:2,next_step:'Prospect meeting'});
 await service.createTask(user,1,{request_id:'prospect-task-0123456789'});
 assert.deepEqual(state.tasks.map(t=>t.title),['Lead call','Prospect meeting']);
});

test('failed stage-map storage rolls back the current-stage columns and preserves the old notes',async()=>{
 const {create,service,state}=await fixture();await create({notes:'Original',next_step:'Keep next'});
 state.setFailNotes(true);
 await assert.rejects(service.update(user,1,{revision:1,stage_notes_version:1,stage:'prospect',notes:'New'}),/stage storage unavailable/);
 assert.equal(state.deals[0].stage,'lead');assert.equal(state.deals[0].notes,'Original');assert.equal(state.deals[0].next_step,'Keep next');assert.equal(state.links[0].revision,1);
});
