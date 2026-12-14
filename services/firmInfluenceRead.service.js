import {pool} from '../db/pool.js';
import {clientFirmId} from './clientFirmScope.js';
import {addScopedInfluenceEntity as addEntity,addScopedInfluenceEdge as addEdge,scoreScopedInfluence as score} from './influence.service.js';
export async function readFirmInfluence(user,{db=pool}={}){
 const firmId=clientFirmId(user),client=await db.connect(),entities=new Map(),edges=new Map(),sources=[];let truncated=false;
 try{await client.query('BEGIN READ ONLY');await client.query("SET LOCAL statement_timeout='5s'");
 for(const [table,type] of [['operational_tasks','task'],['vendors','vendor'],['endorsements','endorsement'],['campaign_crm_contacts','organization']]){
  const exists=(await client.query('SELECT to_regclass($1) AS table_name',['public.'+table])).rows[0]?.table_name;if(!exists)continue;
  const rows=(await client.query(`SELECT to_jsonb(t) AS data FROM public.${table} t WHERE to_jsonb(t)->>'firm_id'=$1 ORDER BY t.id DESC LIMIT 1501`,[String(firmId)])).rows;
  if(rows.length>1500)truncated=true;sources.push(table);
  for(const {data:row} of rows.slice(0,1500)){const name=row.title||row.name||row.full_name||row.organization_name||row.vendor_name||row.endorser_name;if(!name)continue;
   const state=String(row.state||row.state_code||'').trim().toUpperCase();const entity=addEntity(entities,{entity_type:type,entity_name:String(name),state,category:row.category||row.type||row.source,source_table:table,metadata:{source_row_id:String(row.id),firm_id:firmId}});
   if(entity&&state){const node=addEntity(entities,{entity_type:'state',entity_name:state,state,source_table:table,metadata:{firm_id:firmId}});addEdge(edges,entity,node,{relationship_type:'firm_activity_in',weight:1.3,strength:48,source_table:table});}
  }
 }
 const results=score(entities,edges).map(e=>({...e,entity_key:'firm:'+firmId+':'+e.entity_key,firm_id:firmId}));
 // Remap graph references to this firm namespace as well.
 const connections=[...edges.values()].map(e=>({...e,source_key:'firm:'+firmId+':'+e.source_key,target_key:'firm:'+firmId+':'+e.target_key}));
 await client.query('ROLLBACK');return {firm_id:firmId,results,connections,sources,truncated};
 }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
}
export function firmInfluenceResponse(graph,path,query={}){
 let results=graph.results.filter(e=>(!query.state||e.state===String(query.state).toUpperCase())&&(!query.type||e.entity_type===String(query.type).toLowerCase()));results.sort((a,b)=>Number(b.influence_score)-Number(a.influence_score));const base={ok:true,firm_id:graph.firm_id,scope:'firm_operational',model:'existing influence heuristic applied only to this firm',truncated:graph.truncated,source_tables:graph.sources};
 if(path==='/summary'){const summary={total_entities:results.length,total_edges:graph.connections.length,elite_entities:results.filter(e=>e.influence_score>=90).length,high_influence_entities:results.filter(e=>e.influence_score>=75).length,states_covered:new Set(results.map(e=>e.state).filter(Boolean)).size,avg_influence:results.length?results.reduce((s,e)=>s+Number(e.influence_score),0)/results.length:0,top_influence:results[0]?.influence_score||0};const group=key=>[...new Set(results.map(e=>e[key]).filter(Boolean))].map(v=>{const rows=results.filter(e=>e[key]===v);return {[key]:v,count:rows.length,entities:rows.length,avg_score:rows.reduce((s,e)=>s+Number(e.influence_score),0)/rows.length,top_score:Math.max(...rows.map(e=>Number(e.influence_score)))};});return {...base,summary,by_type:group('entity_type'),by_state:group('state')};}
 if(path==='/entity'){const entity=results.find(e=>query.entityKey?e.entity_key===query.entityKey:(!query.entityType||e.entity_type===query.entityType)&&e.entity_name===(query.entityName||query.name));if(!entity)throw Object.assign(new Error('Entity not found in this firm.'),{statusCode:404});return {...base,entity,connections:graph.connections.filter(e=>e.source_key===entity.entity_key||e.target_key===entity.entity_key),alerts:[]};}
 if(['/alerts','/forecast','/predictions','/opportunities','/risk','/momentum'].includes(path))return {...base,results:[],alerts:[],count:0,availability:'unavailable',note:'Global forecasts and alerts are withheld because they do not carry firm ownership.'};
 const limit=Math.max(1,Math.min(250,Number(query.limit)||50));return {...base,results:results.slice(0,limit),count:Math.min(results.length,limit)};
}
