import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
const serviceFile=new URL('../services/firmForecastEvidence.service.js',import.meta.url);
async function load(){
 let code=fs.readFileSync(serviceFile,'utf8').replace("import {pool} from '../db/pool.js';",'const pool={};');
 code=code.replace("from './clientFirmScope.js'",'from '+JSON.stringify(new URL('../services/clientFirmScope.js',import.meta.url).href));
 code=code.replace("from './forecastEvidenceReadBudget.js'",'from '+JSON.stringify(new URL('../services/forecastEvidenceReadBudget.js',import.meta.url).href));
 return import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
}
const tables=['workspaces','tasks','operational_tasks','political_signals','revenue_pipeline_deals','intelligence_reports','influence_predictions','relationship_forecasts','coalition_forecasts'];
function fixture({rows={},unscoped=[],missing=[],failed=[],corrupt=false}={}){
 const calls=[];
 const db={async query(sql,args){
  calls.push({sql,args});
  if(sql.startsWith('SELECT attname')){
   const table=args[0].split('.').at(-1);if(missing.includes(table))return {rows:[]};
   return {rows:['id','source','metadata','updated_at',...(unscoped.includes(table)?[]:['firm_id'])].map(attname=>({attname}))};
  }
  const table=/FROM public\.(\w+)/.exec(sql)?.[1];assert(tables.includes(table));
  assert.match(sql,/WHERE t\.firm_id=\$1/);assert.deepEqual(args,[7]);
  if(failed.includes(table))throw Error('READ_FAILED');
  const eligible=(rows[table]||[]).filter(r=>r.firm_id===args[0]&&!['demo','seed','sample','fallback','modeled_baseline','synthetic'].includes(r.source));
  if(sql.startsWith('SELECT COUNT'))return {rows:[{total:String(eligible.length)}]};
  assert.match(sql,/LIMIT 50/);
  return {rows:(corrupt?[{firm_id:99,id:99,title:'Private other firm'}]:eligible.slice(0,50)).map(data=>({data}))};
 }};
 let active=0,maximum=0;
 const budget=async(db,work)=>{active++;maximum=Math.max(maximum,active);try{await Promise.resolve();return await work(db);}finally{active--;}};
 return {db,budget,calls,get maximum(){return maximum;}};
}
test('source identity comes only from authenticated firm and source reads are bounded to two concurrent loads',async()=>{
 const {createFirmForecastEvidence}=await load();const f=fixture({rows:{tasks:[{firm_id:7,id:1},{firm_id:8,id:2}]}});
 const read=createFirmForecastEvidence(f);await assert.rejects(read({firmId:7}),e=>e.statusCode===403);assert.equal(f.calls.length,0);
 const data=await read({firm_id:7});assert.equal(data.firm_id,7);assert.equal(data.scope,'firmwide');assert(f.maximum<=2);
 assert.equal(data.sources.find(s=>s.key==='tasks').count,1);
 assert(f.calls.every(c=>!/CREATE |INSERT |UPDATE |DELETE |influence_entities|influence_edges/.test(c.sql)));
});
test('legacy forecast tables without direct firm ownership are withheld, even if metadata might name a firm',async()=>{
 const {createFirmForecastEvidence}=await load();const f=fixture({unscoped:tables.slice(6),rows:{influence_predictions:[{id:1,metadata:{firm_id:7},probability:99}]}});
 const data=await createFirmForecastEvidence(f)({firm_id:7});
 assert.equal(data.forecast_availability,'unavailable');for(const source of data.sources.filter(s=>s.forecast)){assert.equal(source.status,'unscoped');assert.equal(source.count,null);assert.deepEqual(source.records,[]);}
 assert(!f.calls.some(c=>/FROM public\.(influence_predictions|relationship_forecasts|coalition_forecasts)/.test(c.sql)));
});
test('owned saved forecasts retain zero values and omit foreign/private fields; output does not invent readiness or momentum',async()=>{
 const {createFirmForecastEvidence}=await load();
 const f=fixture({rows:{influence_predictions:[{id:1,firm_id:7,title:'Own',probability:0,confidence_score:null,private_notes:'SECRET',metadata:{model_version:'v2'}},{id:2,firm_id:8,title:'Foreign',probability:95,metadata:{firm_id:7}},{id:3,firm_id:7,title:'Demo',source:'demo',probability:99}]}});
 const data=await createFirmForecastEvidence(f)({firm_id:7}),source=data.sources.find(s=>s.key==='predictions');
 assert.equal(source.count,1);assert.equal(source.records[0].reported_probability,0);assert.equal(source.records[0].reported_confidence,null);assert.equal(source.records[0].model_version,'v2');
 assert(!JSON.stringify(data).includes('SECRET'));assert(!JSON.stringify(data).includes('Foreign'));assert(!JSON.stringify(data).includes('Demo'));
 assert(!('readiness' in data));assert(!('momentum' in data));
});
test('unavailable sources remain null while readable empty sources are confirmed zero',async()=>{
 const {createFirmForecastEvidence}=await load();const f=fixture({failed:['tasks'],missing:['relationship_forecasts']});
 const data=await createFirmForecastEvidence(f)({firm_id:7});assert.equal(data.availability,'partial');
 assert.equal(data.sources.find(s=>s.key==='tasks').count,null);assert.equal(data.sources.find(s=>s.key==='reports').count,0);assert.equal(data.sources.find(s=>s.key==='relationships').status,'missing');
});
test('contradictory database results fail closed instead of returning another firm record',async()=>{
 const {createFirmForecastEvidence}=await load();const data=await createFirmForecastEvidence(fixture({corrupt:true,rows:{influence_predictions:[{id:1,firm_id:7}]}}))({firm_id:7});
 const source=data.sources.find(s=>s.key==='predictions');assert.equal(source.status,'unavailable');assert.equal(source.count,null);assert(!JSON.stringify(data).includes('Private other firm'));
});
test('saved forecast lists are limited but full owned counts remain disclosed',async()=>{
 const {createFirmForecastEvidence}=await load();const data=await createFirmForecastEvidence(fixture({rows:{influence_predictions:Array.from({length:61},(_,i)=>({id:i+1,firm_id:7,probability:50}))}}))({firm_id:7});
 const s=data.sources.find(s=>s.key==='predictions');assert.equal(s.count,61);assert.equal(s.records.length,50);assert(s.has_more);
});
test('all unavailable sources do not become an available empty forecast',async()=>{
 const {createFirmForecastEvidence}=await load();const data=await createFirmForecastEvidence(fixture({missing:tables}))({firm_id:7});
 assert.equal(data.availability,'unavailable');assert.equal(data.forecast_availability,'unavailable');assert(data.sources.every(s=>s.count===null));
});
test('new API is behind firm context, precedes global read interceptor and preserves old withholding',()=>{
 const route=fs.readFileSync(new URL('../routes/influence.routes.js',import.meta.url),'utf8');
 assert(route.indexOf('router.use(requireFirmContext)')<route.indexOf("router.get('/forecast/evidence'"));
 assert(route.indexOf("router.get('/forecast/evidence'")<route.indexOf("if(req.method!=='GET')"));
 assert.match(route,/readFirmForecastEvidence\(req.user\)/);assert.match(route,/Cache-Control/);
});
