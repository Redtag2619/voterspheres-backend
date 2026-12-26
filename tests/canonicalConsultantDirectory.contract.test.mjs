import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {loadPrior,SQL} from '../services/consultantDirectory/prior.mjs';
import {parseDirectoryFilters,createDirectoryReader,getCanonicalConsultantDirectory} from '../services/consultantDirectory/service.mjs';
const {prior,deps}=await loadPrior(fileURLToPath(new URL('../',import.meta.url)));
const rows=()=>deps.items.map(({profile:p},i)=>({id:i+3,external_id:p.external_id,source:deps.config.source,name:p.name,vendor_name:p.name,website:p.website,phone:p.phone??null,email:p.email??null,category:p.category??'Political services',notes_text:JSON.stringify({directory_profile:p.external_id,source_url:p.source_url,field_sources:p.field_sources,contact_delivery_verified:false,fec_identity_status:'not_linked',entity_type:p.entity_type,committee_id:p.committee_id,identity_basis:p.identity_basis,identity_source_url:p.identity_source_url,contact_purpose:p.contact_purpose}),updated:'fixture',version:'1'}));
const columns=['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at'];
const catalog=columns.map(column_name=>({table_name:'vendors',column_name,data_type:'text',relkind:'r',relrowsecurity:false,relforcerowsecurity:false,inherited:false}));
function fake({inventory=rows(),cols=catalog,readonly='on',failure=null}={}){
 const calls=[];let released=0,connections=0;
 const client={query:async(sql)=>{
  calls.push(sql);if(sql===failure)throw Object.assign(Error('secret database detail'),{code:'57014'});
  if(sql===SQL.readonly)return {rows:[{transaction_read_only:readonly}]};
  if(sql===SQL.catalog)return{rows:cols};
  if(sql===prior.SQL.inventory)return{rows:inventory};
  assert.match(sql,/^(BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY|SET LOCAL |COMMIT|ROLLBACK)/);return{rows:[]};
 },release:()=>released++};
 return {calls,pool:{connect:async()=>{connections++;return client;}},released:()=>released,connections:()=>connections};
}
test('strict query shape, bounded pagination, no client-defined scope',()=>{
 assert.deepEqual(parseDirectoryFilters({q:' a ',limit:'100',offset:'25'}),{q:'a',contact:'all',limit:100,offset:25});
 for(const q of [{limit:'101'},{limit:'0'},{offset:'-1'},{offset:'10001'},{q:['a']},{contact:'ranking'},{workspace_id:'1'},{q:'a'.repeat(121)},{limit:'1e2'}])assert.throws(()=>parseDirectoryFilters(q),{statusCode:400});
});
test('actual pinned inventory reconciles 305 resources, read-only, full count independent of page',async()=>{
 const f=fake(),out=await getCanonicalConsultantDirectory(f.pool,{limit:'25'});
 assert.equal(out.ok,true);assert.equal(out.total,305);assert.equal(out.results.length,25);assert.equal(out.held_profiles,0);assert.equal(out.summary.website,305);
 assert.equal(out.summary.both,154);assert.equal(out.summary.phone,222);assert.equal(out.summary.email,183);
 assert.equal(out.has_more,true);assert.equal(out.ranked,false);assert.equal(out.professional_qualification_verified,false);
 assert.equal(out.availability_verified,false);assert.equal(out.contact_delivery_verified,false);
 assert.equal(f.connections(),1);assert.equal(f.released(),1);assert.match(f.calls[0],/READ ONLY$/);assert.equal(f.calls.at(-1),'COMMIT');
 assert(!f.calls.some(q=>q===SQL.marketplace||/\b(INSERT|UPDATE|DELETE|CREATE)\b/i.test(q)));
 assert(out.results.every(r=>r.source==='sourced_company_directory'&&r.fec_link_status==='not_established_by_directory'&&!('notes_text'in r)&&!('consultant_id'in r)));
});
test('all 305 can be paged without overlap; search and empty filter work',async()=>{
 const f=fake(),read=createDirectoryReader({load:async()=>({prior,deps})});
 const found=[];for(let offset=0;offset<305;offset+=100){const r=await read(f.pool,{limit:'100',offset:String(offset)});found.push(...r.results);}
 assert.equal(new Set(found.map(r=>r.directory_key)).size,305);
 const name=found[0].name;const exact=await read(f.pool,{q:name});assert(exact.results.some(r=>r.name===name));
 const empty=await read(f.pool,{q:'zzzz-nonexistent-fixture'});assert.equal(empty.total,0);assert.equal(empty.unfiltered_total,305);assert.deepEqual(empty.results,[]);
 const complete=await read(f.pool,{contact:'complete'});assert.equal(complete.total,154);assert(complete.results.every(r=>r.contact_status==='complete'));
});
test('research hold withholds profile and reconciles count, without exposing raw hold reasons',async()=>{
 const inventory=rows(),key=deps.items.find(x=>x.category==='consultants').profile.external_id;
 const row=inventory.find(r=>r.external_id===key);row.website='https://different.example.com/';
 const f=fake({inventory}),result=await getCanonicalConsultantDirectory(f.pool,{q:row.name});
 assert.equal(result.held_profiles,1);assert.equal(result.unfiltered_total,304);
 assert(result.results.every(r=>r.directory_key!==key));assert(!('held'in result));
});
test('unsafe scoped catalog, non-read-only transaction, missing baseline and timeout roll back',async()=>{
 for(const options of [{cols:[...catalog,{...catalog[0],column_name:'workspace_id'}]},{readonly:'off'},{inventory:rows().slice(1)},{failure:prior.SQL.inventory}]){
  const f=fake(options);await assert.rejects(getCanonicalConsultantDirectory(f.pool,{}));assert.equal(f.calls.at(-1),'ROLLBACK');assert.equal(f.released(),1);
 }
});
test('invalid filters do not open a database connection',async()=>{const f=fake();await assert.rejects(getCanonicalConsultantDirectory(f.pool,{limit:'0'}));assert.equal(f.connections(),0);});
function route(read){
 const source=fs.readFileSync(new URL('../routes/consultants.routes.js',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'').replace('export default router;','');
 const handlers=new Map(),router={get:(p,fn)=>handlers.set(p,fn)};
 vm.runInNewContext(source,{express:{Router:()=>router},pool:{},getCanonicalConsultantDirectory:read});
 assert(handlers.has('/'));assert(handlers.has('/states'));assert(handlers.has('/direct-mail-directory'));
 return handlers.get('/directory');
}
async function call(handler,req){let status=200,body;const res={status(n){status=n;return this},json(v){body=v;return this},set(){}};await handler(req,res);return JSON.parse(JSON.stringify({status,body}));}
test('actual route rejects missing authentication before any read',async()=>{let reads=0;const r=await call(route(()=>{reads++;}),{query:{}});assert.equal(r.status,401);assert.equal(reads,0);});
test('actual route returns a successful response or sanitized 400/503, not fake empty',async()=>{
 const good=await call(route(async()=>({ok:true,total:305})),{user:{id:1},query:{}});assert.equal(good.body.total,305);
 for(const [error,status] of [[{statusCode:400,message:'secret'},400],[{code:'57014',message:'secret'},503]]){
  const r=await call(route(async()=>{throw error}),{user:{id:1},query:{}});assert.equal(r.status,status);assert.equal(r.body.ok,false);assert(!JSON.stringify(r).includes('secret'));assert(!('results'in r.body));
 }
});
