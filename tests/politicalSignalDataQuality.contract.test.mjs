import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {parseArgs,explicitFirm,readQuality,reconcileOverlap,reviewPage,failureReport,ISSUES,OVERLAP_SQL,REVIEW_SQL,PAGE_SIZE} from "../services/politicalSignalDataQuality.mjs";
import {DEFAULT_FEEDS} from "../services/politicalSignalNewsCore.mjs";
import {INDEX_PREDICATE} from "../services/politicalSignalIntegrity.mjs";
const cli=fileURLToPath(new URL("../scripts/auditPoliticalSignalDataQualityNI25.mjs",import.meta.url));
const raw=(p={})=>({
 total:1675,news:670,non_news:1005,fec_or_fundraising:1005,source_groups:222,news_source_groups:221,missing_source_label:0,
 news_missing_link:2,news_missing_publication_metadata:2,news_unclassified:2,news_missing_key:2,news_without_feed_tag:2,
 non_string_keys:0,whitespace_keys:0,oversized_keys:0,duplicate_key_groups:0,duplicate_key_extra_rows:0,
 duplicate_news_url_groups:0,duplicate_news_url_extra_rows:0,news_other_feed_tag:0,news_approved_feed_tag:668,
 missing_or_invalid_recorded_time:0,future_recorded_time:0,missing_or_invalid_observed_time:0,future_observed_time:0,
 news_recorded_72h:55,news_recorded_7d:670,fec_recorded_7d:1005,...p
});
const group=(mask,n,provenance="no_stored_method",manual_label=false)=>({mask,n:String(n),provenance,manual_label});
const overlap=[group(0,668,"stored_approved_rss_method"),group(31,2,"no_stored_method",true)];
const privateRow=(id,patch={})=>({id,firm_id:7,mask:31,provenance:"no_stored_method",manual_label:true,remaining:"2",title:"Private review example",source:"Manual",title_truncated:false,source_truncated:false,url:null,publication:null,direction:null,feed_position:null,...patch});
function fixture({inventory=raw(),groups=overlap,rows=[privateRow(10),privateRow(20)],index=true,firm=true,readonly=true,schema=true,titleSchema=true,breakOn="",rollbackBroken=false}={}){
 const calls=[],releases=[];
 return {calls,releases,db:{async connect(){
  calls.push(["connect"]);
  return {async query(sql,params){
   calls.push([sql,params]);
   if((breakOn&&sql.includes(breakOn))||(rollbackBroken&&sql==="ROLLBACK"))throw Object.assign(Error("private credential"),{code:"42P01"});
   if(sql.startsWith("SELECT current_setting"))return {rows:[{read_only:readonly?"on":"off",isolation:"repeatable read",timezone:"UTC",row_security:"off"}]};
   if(sql.includes("NI21 schema"))return {rows:[{valid:schema}]};
   if(sql.includes("NI25 review title schema"))return {rows:[{valid:titleSchema}]};
   if(sql.includes("SELECT id FROM public.firms"))return {rows:firm?[{id:7}]:[]};
   if(sql.includes("pg_get_indexdef"))return {rows:index?[{valid:true,amname:"btree",first_key:"firm_id",second_key:"(metadata ->> 'dedupe_key'::text)",predicate:INDEX_PREDICATE}]:[]};
   if(sql.includes("NI21 inventory"))return {rows:[inventory]};
   if(sql===OVERLAP_SQL)return {rows:groups};
   if(sql===REVIEW_SQL)return {rows};
   if(sql==="ROLLBACK"||sql.startsWith("SET LOCAL")||sql.startsWith("BEGIN"))return {rows:[]};
   assert.fail("unexpected SQL");
  },release(destroy){releases.push(destroy)}};
 }}};
}
test("strict modes, cursor and explicit scope; no mutation, probe, or caller scope flags",()=>{
 assert.deepEqual(parseArgs(["--review","--after-id=42"]),{mode:"audit",review:true,afterId:42});
 for(const a of [[],["--apply"],["--audit","--firm=7"],["--audit","--after-id=1"],["--preview","--review"],["--review","--after-id=-1"],["--review","--after-id=2147483648"],["--review","--after-id=01"],["--review","--limit=1000"]])assert.throws(()=>parseArgs(a),{code:"NI25_INVALID_ARGUMENT"});
 for(const v of [undefined,"",0,-1,"7 OR 1=1",2147483648,[]])assert.throws(()=>explicitFirm(v),{code:"NI25_EXPLICIT_FIRM_REQUIRED"});
});
test("preview and rejected modes run without DB dependencies or credentials",()=>{
 for(const [a,n] of [[["--preview"],0],[["--repair"],1],[["--review"],1]]){
  const r=spawnSync(process.execPath,[cli,...a],{encoding:"utf8",env:{...process.env,NI25_FIRM_ID:"",DATABASE_URL:"invalid"}});
  assert.equal(r.status,n,r.stderr);const p=JSON.parse(r.stdout);assert.equal(p.database_writes,0);assert.equal(p.source_network_requests,0);if(n===0)assert.equal(p.database_connections,0);
 }
});
test("synthetic replay: ten flags on two distinct rows, not ten bad rows",()=>{
 const r=reconcileOverlap(overlap,raw());
 assert.equal(r.affected_news_records,2);assert.equal(r.missing_field_observations,10);assert.equal(r.news_records_without_these_five_flags,668);
 assert.deepEqual(r.overlap_patterns,[{issues:ISSUES.map(x=>x[0]),records:2}]);
 assert.equal(r.manual_source_label.affected,2);assert.equal(r.stored_method_labels.no_stored_method.affected,2);
});
test("disjoint issues, partial overlap, and stored method labels remain separate",()=>{
 const groups=[group(0,665,"stored_approved_rss_method"),group(3,2),group(4,1,"stored_other_method"),group(24,2,"stored_approved_rss_method")];
 const r=reconcileOverlap(groups,raw({news_unclassified:1}));
 assert.equal(r.affected_news_records,5);assert.equal(r.missing_field_observations,9);assert.equal(r.overlap_patterns.length,3);
 assert.equal(r.stored_method_labels.stored_approved_rss_method.affected,2);
});
test("overlap mismatches, duplicate groups, invalid masks, booleans or counts fail closed",()=>{
 for(const groups of [[group(0,669),group(31,1)],[...overlap,overlap[0]],[group(32,670)],[group(0,670,"fake")],[group(0,670,"no_stored_method",1)],[group(0,-1)],[group(0,0)],null])assert.throws(()=>reconcileOverlap(groups,raw()));
});
test("empty scoped inventory is zero records, not an assertion of source health",()=>{
 const r=reconcileOverlap([],raw({news:0,...Object.fromEntries(ISSUES.map(([k])=>[k,0]))}));
 assert.equal(r.affected_news_records,0);assert.equal(r.news_records,0);
});
test("aggregate audit uses one verified read-only snapshot and never reads private titles",async()=>{
 const f=fixture(),r=await readQuality(f.db,"7");
 assert.equal(r.status,"evidence_review_required");assert.equal(r.database_writes,0);assert.equal(r.alert_records_changed,0);assert.equal(r.review_queue,null);
 assert.equal(r.same_snapshot_counts_reconciled,true);assert.equal(r.read_only_transaction_confirmed,true);
 assert.equal(f.calls[1][0],"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
 assert.deepEqual(f.calls.find(x=>x[0]===OVERLAP_SQL)[1],[7]);
 assert.deepEqual(f.calls.find(x=>x[0].includes("NI21 inventory"))[1],[7,DEFAULT_FEEDS]);
 assert.ok(!f.calls.some(x=>x[0]===REVIEW_SQL||x[0].includes("NI25 review title schema")));
 assert.doesNotMatch(JSON.stringify(r),/Private review example|signal_id/);
 assert.equal(f.calls.at(-1)[0],"ROLLBACK");assert.deepEqual(f.releases,[false]);
});
test("review is separately opt-in and uses bound tenant, integer cursor and fixed page size",async()=>{
 const f=fixture(),r=await readQuality(f.db,7,{review:true});
 assert.deepEqual(f.calls.find(x=>x[0]===REVIEW_SQL)[1],[7,0,PAGE_SIZE,DEFAULT_FEEDS]);
 const q=r.review_queue;assert.equal(q.returned,2);assert.equal(q.has_more,false);
 assert.ok(q.items.every(x=>x.disposition==="pending_evidence_review"&&x.repair_authorized===false&&x.stored_evidence.classification===null&&x.stored_evidence.feed_id===null));
 assert.match(REVIEW_SQL,/p\.firm_id=e\.firm_id/);
 assert.match(OVERLAP_SQL,/WHERE firm_id=\$1 AND signal_type='news'/);
 assert.match(REVIEW_SQL,/id>\$2[\s\S]*LIMIT \$3/);
 assert.doesNotMatch(REVIEW_SQL,/p\.summary|p\.metadata AS /);
});
test("review protects URL credentials and query values; no fabricated date, feed or label",()=>{
 const s=reconcileOverlap([group(0,668),group(24,2)],raw({news_missing_link:0,news_missing_publication_metadata:0,news_unclassified:0}));
 const rows=[privateRow(10,{mask:24,url:"https://user:secret@example.test/a",publication:"invented date",direction:"neutral"}),privateRow(20,{mask:24,url:"https://example.test/a?token=secret",publication:"2026-12-25T00:00:00.000Z",direction:"positive"})];
 const r=reviewPage(rows,7,0,s);
 assert.equal(r.items[0].stored_evidence.article_link.status,"present_but_not_safe_to_export");
 assert.equal(r.items[1].stored_evidence.article_link.status,"present_with_query_or_fragment_withheld");
 assert.equal(r.items[0].stored_evidence.publication.stored_value,null);
 assert.equal(r.items[1].stored_evidence.publication.stored_value,"2026-12-25T00:00:00.000Z");
 assert.doesNotMatch(JSON.stringify(r),/secret|invented date/);
});
test("bounded pages, continued cursor, out-of-range and inconsistent count behavior",()=>{
 const inv=raw(Object.fromEntries(ISSUES.map(([k])=>[k,60])));
 const s=reconcileOverlap([group(0,610),group(31,60)],inv);
 const first=reviewPage(Array.from({length:50},(_,i)=>privateRow(i+1,{remaining:"60"})),7,0,s);
 assert.equal(first.has_more,true);assert.equal(first.next_after_id,50);
 const last=reviewPage(Array.from({length:10},(_,i)=>privateRow(51+i,{remaining:"10"})),7,50,s);
 assert.equal(last.has_more,false);assert.equal(last.returned,10);
 assert.equal(reviewPage([],7,60,s).returned,0);
 assert.throws(()=>reviewPage([],7,0,s),{code:"NI25_BAD_COUNTS"});
});
test("cross-tenant, repeat ID, invalid classification scope and count mismatches are refused",()=>{
 const s=reconcileOverlap(overlap,raw());
 for(const rows of [[privateRow(10,{firm_id:8}),privateRow(20)],[privateRow(10),privateRow(10)],[privateRow(10,{direction:"neutral"}),privateRow(20)],[privateRow(10,{feed_position:1}),privateRow(20)],[privateRow(10,{remaining:"1"}),privateRow(20)]])assert.throws(()=>reviewPage(rows,7,0,s));
});
test("scope or option error does not connect; transaction, schema and firm verified before inventory",async()=>{
 for(const [firm,options] of [["invalid",{}],[7,{review:false,afterId:10}]]){
  const f=fixture();await assert.rejects(readQuality(f.db,firm,options));assert.equal(f.calls.length,0);
 }
 for(const [opts,code] of [[{readonly:false},"NI25_NOT_READ_ONLY"],[{schema:false},"NI25_SCHEMA_MISMATCH"],[{titleSchema:false},"NI25_SCHEMA_MISMATCH"],[{firm:false},"NI25_FIRM_NOT_FOUND"]]){
  const f=fixture(opts);await assert.rejects(readQuality(f.db,7,{review:true}),{code});
  assert.ok(!f.calls.some(x=>x[0].includes("NI21 inventory")));assert.deepEqual(f.releases,[false]);
 }
});
test("index failure remains visible; database error sanitized; rollback/begin uncertainty discards connection",async()=>{
 const f=fixture({index:false});assert.equal((await readQuality(f.db,7)).status,"dedupe_index_attention_required");
 for(const [opts,code,discard] of [[{breakOn:"NI25 overlap"},"NI25_DB_READ_FAILED",false],[{rollbackBroken:true},"NI25_ROLLBACK_FAILED",true],[{breakOn:"BEGIN"},"NI25_DB_READ_FAILED",true]]){
  const f=fixture(opts);await assert.rejects(readQuality(f.db,7),{code});assert.deepEqual(f.releases,[discard]);
 }
 assert.doesNotMatch(JSON.stringify(failureReport(Error("private credential"))),/credential/);
});
