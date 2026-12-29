import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {spawnSync} from "node:child_process";
import {parseArgs,explicitCaseFirm,preview,validateReview,runCase,CASES,MARKER,REVIEW_SCHEMA,failure} from "../services/politicalSignalEvidenceClassification.mjs";
import {manualSignalType,manualMetadata,INDEX_PREDICATE} from "../services/politicalSignalIntegrity.mjs";
import {INVENTORY_SQL,validateInventory} from "../services/politicalSignalReliability.mjs";

const idx={valid:true,amname:"btree",first_key:"firm_id",second_key:"metadata->>'dedupe_key'",predicate:INDEX_PREDICATE};
function row(c){return {id:c.id,firm_id:7,workspace_id:c.workspace?10:null,signal_type:"news",source:"Manual",title:c.title,summary:"unchanged",state:"LA",county:null,severity:"medium",risk:"Elevated",signal_score:55,url:null,metadata:c.workspace?{note:"preserve"}:null,created_at:"2026-11-12T00:00:00",updated_at:"2026-11-12T00:00:00",observed_at:"2026-11-12T00:00:00"}}
const keys=[...INVENTORY_SQL.matchAll(/AS (\w+)(?=,|\nFROM)/g)].map(m=>m[1]);
function inv(rows){
 const news=rows.filter(r=>r.signal_type==="news").length;
 const o=Object.fromEntries(keys.map(k=>[k,"0"]));
 return {...o,total:String(rows.length),news:String(news),non_news:String(rows.length-news),fec_or_fundraising:"0",source_groups:"1",news_source_groups:news?"1":"0",news_missing_link:String(news),news_missing_publication_metadata:String(news),news_unclassified:String(news),news_missing_key:String(news),news_without_feed_tag:String(news),news_approved_feed_tag:"0",news_other_feed_tag:"0",news_recorded_72h:"0",news_recorded_7d:"0",fec_recorded_7d:"0"};
}
function projection(r){const {signal_type,metadata,...rest}=r;const {[MARKER]:_,...original}=metadata??{};return {row_json:JSON.stringify(r),preserved_json:JSON.stringify(rest),preserved_metadata_json:JSON.stringify(original)}}
function fake({initial=CASES.map(row),badRef=false,changedReference=false,wrongTx=false,commitFail=false,failUpdate=false,failPost=false,idxValid=true,missingSchema=false}={}){
 let rows=structuredClone(initial),saved=structuredClone(initial),writes=0,readOnly=true;const calls=[],releases=[];
 const db={async connect(){return {async query(sql,params=[]){
  calls.push({sql,params});
  if(sql.startsWith("BEGIN")){readOnly=sql.endsWith("READ ONLY");return {rows:[]}}
  if(sql.includes("current_setting"))return {rows:[{read_only:wrongTx?"bad":readOnly?"on":"off",isolation:"repeatable read",timezone:"UTC",row_security:"off"}]};
  if(sql.includes("NI21 schema")||sql.includes("NI251 case schema"))return {rows:[{valid:!missingSchema}]};
  if(sql.includes("FROM public.firms"))return {rows:[{id:7}]};
  if(sql.includes("pg_get_indexdef"))return {rows:[idxValid?idx:{...idx,valid:false}]};
  if(sql.includes("NI251 case rows")){assert.deepEqual(params,[7,[1297,1298]]);return {rows:rows.map(projection)}}
  if(sql.includes("NI251 response refs"))return {rows:[{id:22,firm_id:badRef?9:7,political_signal_id:1297,workspace_id:changedReference&&writes?11:10}]};
  if(sql.includes("NI251 workspace refs"))return {rows:params[0].map(id=>({id,firm_id:7}))};
  if(sql.includes("NI21 inventory"))return {rows:[inv(rows)]};
  if(sql.includes("NI251 case update")){
   assert.equal(readOnly,false);assert.equal(params[0],7);assert.ok([1297,1298].includes(params[1]));
   if(failUpdate)throw Error("private SQL error");
   const r=rows.find(r=>r.id===params[1]);assert.equal(JSON.stringify(r),params[4]);
   r.signal_type=params[2];r.metadata={...(r.metadata??{}),[MARKER]:JSON.parse(params[3])};writes++;
   if(failPost)r.summary="unexpected change";
   return {rows:[projection(r)]};
  }
  if(sql==="ROLLBACK"){rows=structuredClone(saved);return {rows:[]}}
  if(sql==="COMMIT"){if(commitFail)throw Error("uncertain");saved=structuredClone(rows);return {rows:[]}}
  return {rows:[]}
 },release(d){releases.push(d)}}}};
 return {db,calls,releases,rows:()=>rows,writes:()=>writes};
}
async function reviewFor(f=fake(),dispositions=["acceptance_test","manual_observation"]){
 const r=await runCase(f.db,{mode:"review",firmId:7});
 return {...r.review_template,reviewer:"Authorized Operator",attested_at:new Date().toISOString(),decisions:r.review_template.decisions.map((d,i)=>({...d,disposition:dispositions[i],basis:dispositions[i]==="defer"?"not_established":"operator_firsthand_confirmation",evidence_reference:dispositions[i]==="defer"?"No original provenance verified.":"Personally confirmed internal purpose."}))};
}
test("offline preview and strict CLI reject unsafe modes without dependencies",()=>{
 assert.equal(preview().database_connections,0);assert.equal(preview().apply_allowed,false);
 for(const a of [[],["--apply"],["--review","--firm=7"],["--plan","--review-file="],["--apply","--review-file=x","--expect-plan=garbage"]])assert.throws(()=>parseArgs(a),/NI251_INVALID_ARGUMENT/);
 assert.deepEqual(parseArgs(["--plan","--review-file=sample.json"]),{mode:"plan",file:"sample.json"});
 assert.equal(explicitCaseFirm("7"),7);for(const x of [undefined,4,0,"7.0"])assert.throws(()=>explicitCaseFirm(x));
 const p=spawnSync(process.execPath,["scripts/reviewPoliticalSignalEvidenceNI251.mjs","--preview"],{encoding:"utf8"});
 assert.equal(p.status,0);assert.equal(JSON.parse(p.stdout).status,"case_review_plan_ready");
 const rejected=spawnSync(process.execPath,["scripts/reviewPoliticalSignalEvidenceNI251.mjs","--review"],{encoding:"utf8",env:{}});
 assert.equal(rejected.status,1);assert.equal(JSON.parse(rejected.stdout).code,"NI251_CASE_FIRM_REQUIRED");
});
test("manual intake rejects news and acceptance-test types including case variants, and record marker cannot be supplied",()=>{
 for(const v of ["news"," NEWS ","News","acceptance_test"," Acceptance_Test "])assert.throws(()=>manualSignalType(v),/manual non-news/);
 assert.equal(manualSignalType(undefined),"general");assert.equal(manualSignalType("polling"),"polling");
 assert.throws(()=>manualMetadata({[MARKER]:{disposition:"acceptance_test"}}),/NI12_RESERVED/);
 const route=fs.readFileSync(new URL("../routes/livePoliticalSignals.routes.js",import.meta.url),"utf8");
 assert.match(route,/const signalType = manualSignalType\(req.body\?\.signal_type\)/);
 assert.match(route,/signal_type:\s*signalType,/);
 assert.ok(route.indexOf("const signalType =")<route.indexOf("const created = await pool.query"));
});
test("review is read only, exact scope, and leaves both records pending without approval",async()=>{
 const f=fake(),r=await runCase(f.db,{mode:"review",firmId:"7"});
 assert.equal(r.status,"case_evidence_review_required");assert.equal(r.pending_records,2);assert.equal(r.signal_records_changed,0);assert.equal(r.review_template.schema,REVIEW_SCHEMA);assert.ok(r.review_template.decisions.every(d=>d.disposition==="pending"));assert.equal(r.case_records[0].response_references,1);assert.equal(r.case_records[1].workspace_linked,false);assert.equal(f.calls.at(-1).sql,"ROLLBACK");assert.equal(f.writes(),0);assert.doesNotMatch(JSON.stringify(r),/"summary"|"metadata":|"note"/);
});
test("bad provenance review, incomplete decisions, unrecognized basis and stale dates rejected",async()=>{
 const r=await reviewFor(); assert.equal(validateReview(r).decisions.length,2);
 for(const change of [{...r,reviewer:""},{...r,firm_id:8},{...r,attested_at:"2020-01-01T00:00:00.000Z"},{...r,decisions:[r.decisions[0],r.decisions[0]]},{...r,decisions:r.decisions.map(d=>({...d,basis:"title_suggests_test"}))},{...r,decisions:r.decisions.map(d=>({...d,disposition:"pending"}))}]){
  assert.throws(()=>validateReview(change),/NI251_REVIEW_INVALID/);
 }
});
test("plan is read only; exact reviewed row and relationship hashes are mandatory",async()=>{
 const f=fake(),r=await reviewFor(f);
 const p=await runCase(f.db,{mode:"plan",firmId:7,review:r});
 assert.equal(p.status,"case_reclassification_plan_ready");assert.equal(p.approved_records,2);assert.equal(p.apply_allowed,true);assert.equal(f.writes(),0);
 const bad=structuredClone(r);bad.decisions[0].row_sha256="f".repeat(64);
 await assert.rejects(runCase(f.db,{mode:"plan",firmId:7,review:bad}),/NI251_REVIEW_STALE/);
 const drift=structuredClone(r);drift.decisions[1].relationships_sha256="b".repeat(64);
 await assert.rejects(runCase(f.db,{mode:"plan",firmId:7,review:drift}),/NI251_REVIEW_STALE/);
});
test("exact-plan apply changes only type and audit marker; ids, workspace, scores and other data unchanged",async()=>{
 const f=fake(),r=await reviewFor(f),p=await runCase(f.db,{mode:"plan",firmId:7,review:r});
 const result=await runCase(f.db,{mode:"apply",firmId:7,review:r,expectedPlan:p.plan_sha256});
 assert.equal(result.status,"case_reclassification_committed");assert.equal(result.signal_records_changed,2);assert.equal(result.inventory_after.news,0);assert.equal(result.inventory_after.non_news,2);assert.equal(result.alert_records_changed,0);assert.equal(result.relationships_preserved,true);assert.equal(f.calls.at(-1).sql,"COMMIT");
 const after=f.rows();for(let i=0;i<after.length;i++){const original=row(CASES[i]);assert.equal(after[i].metadata[MARKER].original_row_sha256,r.decisions[i].row_sha256);const copy={...after[i],signal_type:original.signal_type,metadata:original.metadata};assert.deepEqual(copy,original)}
 assert.equal(after[0].signal_type,"acceptance_test");assert.equal(after[1].signal_type,"general");
 assert.equal((await runCase(f.db,{mode:"verify",firmId:7})).status,"case_classification_verified");
});
test("both deferred never allow a write; partial approval leaves deferred case unchanged",async()=>{
 const f=fake(),d=await reviewFor(f,["defer","defer"]),p=await runCase(f.db,{mode:"plan",firmId:7,review:d});assert.equal(p.apply_allowed,false);
 await assert.rejects(runCase(f.db,{mode:"apply",firmId:7,review:d,expectedPlan:p.plan_sha256}),/NI251_NOTHING_APPROVED/);assert.equal(f.writes(),0);
 const a=await reviewFor(f,["acceptance_test","defer"]),plan=await runCase(f.db,{mode:"plan",firmId:7,review:a});
 const result=await runCase(f.db,{mode:"apply",firmId:7,review:a,expectedPlan:plan.plan_sha256});assert.equal(result.signal_records_changed,1);assert.deepEqual(f.rows()[1],row(CASES[1]));assert.equal(result.inventory_after.news,1);
 const next=await runCase(f.db,{mode:"review",firmId:7});
 assert.equal(next.review_template.decisions[0].disposition,"retain_classified");
 const subsequent={...next.review_template,reviewer:"Authorized Operator",attested_at:new Date().toISOString(),decisions:next.review_template.decisions.map((x,i)=>i===0?x:{...x,disposition:"manual_observation",basis:"documented_internal_record",evidence_reference:"Confirmed record in operator's internal review."})};
 const nextPlan=await runCase(f.db,{mode:"plan",firmId:7,review:subsequent});
 assert.equal(nextPlan.approved_records,1);
 const final=await runCase(f.db,{mode:"apply",firmId:7,review:subsequent,expectedPlan:nextPlan.plan_sha256});
 assert.equal(final.inventory_after.news,0);
});
test("wrong plan, wrong firm, mismatch, foreign links, wrong transaction and absent index cannot modify",async()=>{
 const f=fake(),r=await reviewFor(f);
 await assert.rejects(runCase(f.db,{mode:"apply",firmId:7,review:r,expectedPlan:"a".repeat(64)}),/NI251_PLAN_MISMATCH/);assert.equal(f.writes(),0);
 for(const [opts,code] of [[{badRef:true},/NI251_RELATIONSHIP_INVALID/],[{wrongTx:true},/NI251_TRANSACTION_MISMATCH/],[{idxValid:false},/NI251_INDEX_REQUIRED/],[{missingSchema:true},/NI251_SCHEMA_MISMATCH/],[{initial:CASES.map((c,i)=>({...row(c),title:i===0?"Other":c.title}))},/NI251_CASE_DRIFT/]]){
  const x=fake(opts);await assert.rejects(runCase(x.db,{mode:"apply",firmId:7,review:r,expectedPlan:"a".repeat(64)}),code);assert.equal(x.writes(),0);
 }
 await assert.rejects(runCase(f.db,{mode:"review",firmId:8}),/NI251_CASE_FIRM_REQUIRED/);
});
test("post-update drift or relationship change rolls back; commit uncertainty reports unknown",async()=>{
 const base=fake(),r=await reviewFor(base),p=await runCase(base.db,{mode:"plan",firmId:7,review:r});
 for(const opts of [{failPost:true},{changedReference:true},{failUpdate:true}]){
  const f=fake(opts);await assert.rejects(runCase(f.db,{mode:"apply",firmId:7,review:r,expectedPlan:p.plan_sha256}));assert.deepEqual(f.rows(),CASES.map(row));assert.equal(f.calls.at(-1).sql,"ROLLBACK");
 }
 const f=fake({commitFail:true});await assert.rejects(runCase(f.db,{mode:"apply",firmId:7,review:r,expectedPlan:p.plan_sha256}),/NI251_COMMIT_UNCERTAIN/);assert.equal(f.releases.at(-1),true);assert.equal(failure({code:"NI251_COMMIT_UNCERTAIN"},"apply").database_writes,null);
});
