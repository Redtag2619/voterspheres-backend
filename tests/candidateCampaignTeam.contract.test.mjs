import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {parseCampaignTeamUpdate,saveCampaignTeam,createCampaignTeamHandler,TEAM_FIELDS} from "../services/candidateCampaignTeam.mjs";
const read=p=>fs.readFileSync(new URL("../"+p,import.meta.url),"utf8").replace(/\r\n/g,"\n");
const body=(field,value,expected=null)=>({changes:{[field]:value},expected:{[field]:expected}});
const team=Object.fromEntries(TEAM_FIELDS.map(f=>[f,null]));
test("strict field scope, exact numeric ID, validated names, explicit clears and original values",()=>{
 const f=TEAM_FIELDS[1];
 assert.deepEqual(parseCampaignTeamUpdate("7",body(f,"  Jane O'Neil  ")),{id:7,fields:[f],values:["Jane O'Neil"],expected:[null]});
 assert.deepEqual(parseCampaignTeamUpdate("7",body(f,"","Former Manager")).values,[null]);
 for (const id of ["0","-1","1.1","1e3","01","9007199254740993",7,"7/other"]) assert.throws(()=>parseCampaignTeamUpdate(id,body(f,"Example")));
 for(const input of [null,{},body("email","example@invalid.test"),body("__proto__","x"),body(f,["x"]),body(f,"x\ny"),body(f,"x".repeat(201)),body(f,null),{changes:{[f]:"x"},expected:{}},{...body(f,"x"),admin_locked:true}]) assert.throws(()=>parseCampaignTeamUpdate("7",input),{code:"INVALID_TEAM_UPDATE"});
});
test("unknown fields and malformed IDs cannot reach SQL",async()=>{
 let calls=0;
 const pool={query:async()=>{calls++;throw Error("unexpected")}};
 await assert.rejects(saveCampaignTeam(pool,"7",body("contact_email","x")),{code:"INVALID_TEAM_UPDATE"});
 await assert.rejects(saveCampaignTeam(pool,"7e1",body(TEAM_FIELDS[0],"x")),{code:"INVALID_TEAM_UPDATE"});
 assert.equal(calls,0);
});
test("first saved name uses bound insert/upsert, checks existing expected values, returns only team",async()=>{
 let call;
 const f=TEAM_FIELDS[0],value="N'ame; --";
 const r=await saveCampaignTeam({query:async(sql,args)=>{call={sql,args};return {rows:[{candidate_exists:true,team:{candidate_id:7,...team,[f]:value,email:"not returned"}}]};}},"7",body(f,value));
 assert.equal(r.status,200);assert.deepEqual(r.body.team,{...team,[f]:value});assert.equal(r.body.candidate_id,"7");
 assert(!call.sql.includes(value));assert.deepEqual(call.args,[7,value,null]);
 assert.match(call.sql,/INSERT INTO candidate_profiles \(candidate_id, chief_of_staff_name, source_label, created_at, updated_at\)/);
 assert.match(call.sql,/FROM candidates c WHERE c.id = \$1/);
 assert.match(call.sql,/ON CONFLICT \(candidate_id\) DO UPDATE SET chief_of_staff_name = \$2::text, updated_at = NOW\(\)/);
 assert.match(call.sql,/NULLIF\(candidate_profiles.chief_of_staff_name, ''\) IS NOT DISTINCT FROM \$3::text/);
 assert.doesNotMatch(call.sql,/locked_fields|admin_locked|is_verified|contact_confidence|contact_source_url|email|phone/);
});
test("edit or clear existing fields uses update only and compare-before-overwrite",async()=>{
 let call;const f=TEAM_FIELDS[2],g=TEAM_FIELDS[3];
 const r=await saveCampaignTeam({query:async(sql,args)=>{call={sql,args};return {rows:[{candidate_exists:true,team:{candidate_id:7,...team,[g]:"New"}}]};}},"7",{changes:{[g]:"New",[f]:null},expected:{[g]:null,[f]:"Old"}});
 assert.equal(r.status,200);
 assert.match(call.sql,/UPDATE candidate_profiles SET finance_director_name = \$2::text, political_director_name = \$3::text, updated_at = NOW/);
 assert.doesNotMatch(call.sql,/INSERT INTO|locked_fields|source_label|is_verified/);
 assert.deepEqual(call.args,[7,null,"New","Old",null]);
 assert.match(call.sql,/NULLIF\(candidate_profiles.finance_director_name, ''\) IS NOT DISTINCT FROM \$4::text AND NULLIF\(candidate_profiles.political_director_name, ''\) IS NOT DISTINCT FROM \$5::text/);
});
test("missing candidate and concurrent conflicting edits never report success",async()=>{
 for(const [exists,status] of [[true,409],[false,404]]){
  const r=await saveCampaignTeam({query:async()=>({rows:[{candidate_exists:exists,team:null}]})},"7",body(TEAM_FIELDS[1],"Name","Old"));
  assert.equal(r.status,status);assert.equal(r.body.ok,false);
 }
});
test("route uses existing authenticated mount and exact platform administrator roles before database handler",()=>{
 const index=read("index.js"),routes=read("routes/candidates.routes.js"),auth=read("middleware/authorization.middleware.js");
 assert.match(index,/app\.use\("\/api\/candidates", requireAuth, candidatesRoutes\)/);
 assert.match(routes,/router\.patch\("\/:id\/campaign-team", requireCurrentRoles\("platform_admin", "super_admin"\), createCampaignTeamHandler\(pool\)\)/);
 const source=auth.slice(auth.indexOf("export function requireCurrentRoles"),auth.indexOf("export const requirePlatformOperator")).replace("export function","function");
 const guard=vm.runInNewContext(source+'\nrequireCurrentRoles("platform_admin","super_admin")');
 for(const role of ["admin","firm_admin","platform_operator","user","analyst","", "platform_admin","super_admin"]){
  const res={code:null,status(n){this.code=n;return this;},json(){}};let next=false;
  guard({user:role?{role}:null},res,()=>{next=true;});
  assert.equal(next,["platform_admin","super_admin"].includes(role));
  if(!next)assert.equal(res.code,role?403:401);
 }
});
test("handler sanitizes database errors and malformed response identities",async()=>{
 for(const query of [async()=>{throw Error("database secret");},async()=>({rows:[{candidate_exists:true,team:{candidate_id:8,...team}}]})]){
  const res={status(n){this.code=n;return this;},json(b){this.body=b;return this;}};
  await createCampaignTeamHandler({query})({params:{id:"7"},body:body(TEAM_FIELDS[1],"New")},res);
  assert.equal(res.code,500);assert.equal(res.body.code,"TEAM_SAVE_FAILED");assert(!JSON.stringify(res.body).includes("database secret"));
 }
});
test("primary candidate profile refresh no longer rewrites staff snapshots during upsert",()=>{
 const source=read("services/candidateProfiles.service.js");
 const refresh=source.slice(source.indexOf("export async function enrichCandidateProfile("),source.indexOf("export async function enrichAllCandidateProfiles("));
 for(const f of TEAM_FIELDS){
  assert.match(refresh,new RegExp(f+": existing\\."+f));
  assert.doesNotMatch(refresh,new RegExp(f+" = (COALESCE\\()?EXCLUDED\\."));
 }
});
