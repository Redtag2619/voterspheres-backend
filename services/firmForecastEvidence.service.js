import {pool} from '../db/pool.js';
import {clientFirmId} from './clientFirmScope.js';
import {withForecastEvidenceBudget} from './forecastEvidenceReadBudget.js';
const specs=[
 {key:'workspaces',table:'workspaces',label:'Saved workspaces'},
 {key:'tasks',table:'tasks',label:'Command Center tasks'},
 {key:'operational_tasks',table:'operational_tasks',label:'Other operational tasks'},
 {key:'signals',table:'political_signals',label:'Saved political signals'},
 {key:'pipeline',table:'revenue_pipeline_deals',label:'Saved pipeline records'},
 {key:'reports',table:'intelligence_reports',label:'Saved intelligence reports'},
 {key:'predictions',table:'influence_predictions',label:'Saved entity forecasts',forecast:true},
 {key:'relationships',table:'relationship_forecasts',label:'Saved relationship forecasts',forecast:true},
 {key:'coalitions',table:'coalition_forecasts',label:'Saved coalition forecasts',forecast:true},
];
const text=(value,max=2000)=>typeof value==='string'?value.slice(0,max):'';
const numeric=value=>!['number','string'].includes(typeof value)||String(value).trim()===''?null:Number.isFinite(Number(value))&&Number(value)>=0&&Number(value)<=100?Number(value):null;
function sourceFilters(columns){
 const terms=[];
 if(columns.has('source'))terms.push("lower(COALESCE(t.source::text,'')) NOT IN ('demo','seed','sample','fallback','modeled_baseline','synthetic')");
 if(columns.has('is_demo'))terms.push("lower(COALESCE(t.is_demo::text,'')) NOT IN ('true','1')");
 if(columns.has('metadata')){
  terms.push("lower(COALESCE(to_jsonb(t.metadata)->>'source','')) NOT IN ('demo','seed','sample','fallback','modeled_baseline','synthetic')");
  for(const flag of ['is_demo','demo','synthetic'])terms.push(`lower(COALESCE(to_jsonb(t.metadata)->>'${flag}','')) NOT IN ('true','1')`);
 }
 return terms.length?' AND '+terms.join(' AND '):'';
}
function cleanForecast(row,kind){
 return {id:String(row.id),kind,title:text(row.title,300)||text(row.entity_name||row.lead_entity_name,300)||'Saved forecast record',
  entity_name:text(row.entity_name||row.lead_entity_name,300),state:text(row.state,30),detail:text(row.detail),
  reported_probability:numeric(row.probability),reported_confidence:numeric(row.confidence_score),
  calculated_at:text(row.calculated_at||row.updated_at||row.created_at,100),
  model_version:text(row.model_version||row.metadata?.model_version,100),status:text(row.status,100)};
}
export function createFirmForecastEvidence({db=pool,budget=withForecastEvidenceBudget}={}){
 return async function read(user){
  const firm=clientFirmId(user); // Only the authenticated actor supplies ownership.
  const outputs=new Array(specs.length);let cursor=0;
  async function worker(){while(cursor<specs.length){const index=cursor++,spec=specs[index];
   try{
    outputs[index]=await budget(db,async client=>{
     const metadata=await client.query('SELECT attname FROM pg_attribute WHERE attrelid=to_regclass($1) AND attnum>0 AND NOT attisdropped',['public.'+spec.table]);
     const columns=new Set(metadata.rows.map(row=>row.attname));
     const base={key:spec.key,label:spec.label,forecast:Boolean(spec.forecast),table:spec.table,count:null,records:[],has_more:false};
     if(!columns.size)return {...base,status:'missing',note:'This saved-data source is not available in this deployment.'};
     if(!columns.has('firm_id'))return {...base,status:'unscoped',note:'This source does not identify which firm owns its records. Shared or global rows are withheld.'};
     const where='WHERE t.firm_id=$1'+sourceFilters(columns);
     const result=await client.query(`SELECT COUNT(*)::text AS total FROM public.${spec.table} t ${where}`,[firm]);
     const total=result.rows[0]?.total;
     if(typeof total!=='string'||!/^\d+$/.test(total))throw Error('INVALID_COUNT');
     const count=Number(total);
     if(!Number.isSafeInteger(count)||count<0)throw Error('INVALID_COUNT');
     let records=[];
     if(spec.forecast&&count){
      const order=['calculated_at','updated_at','created_at','id'].find(key=>columns.has(key));
      const tail=order?` ORDER BY t.${order} DESC NULLS LAST${order!=='id'&&columns.has('id')?',t.id DESC':''}`:'';
      const rows=await client.query(`SELECT to_jsonb(t) AS data FROM public.${spec.table} t ${where}${tail} LIMIT 50`,[firm]);
      // Defense in depth: never return contradictory or unowned rows, even if a reader misbehaves.
      if(rows.rows.some(({data})=>String(data?.firm_id)!==String(firm)))throw Error('INVALID_OWNERSHIP');
      records=rows.rows.map(({data})=>cleanForecast(data,spec.key));
     }
     return {...base,status:'available',count,records,has_more:count>records.length&&Boolean(spec.forecast),note:spec.forecast?'Stored model outputs; calibration and methodology are not independently verified.':'Actual saved records in this firm, excluding explicitly marked demo/sample records. These are not predictions.'};
    });
   }catch(error){outputs[index]={key:spec.key,label:spec.label,table:spec.table,forecast:Boolean(spec.forecast),status:'unavailable',count:null,records:[],has_more:false,note:error?.code==='FORECAST_EVIDENCE_READ_TIMEOUT'?'This source took too long to respond. Retry the refresh.':'Source could not be read. It is not confirmed empty.'};}
  }}
  await Promise.all([worker(),worker()]);
  const forecastSources=outputs.filter(source=>source.forecast),readable=outputs.filter(source=>source.status==='available');
  return {ok:true,build:'firm-forecast-evidence-1',firm_id:firm,scope:'firmwide',retrieved_at:new Date().toISOString(),
   availability:!readable.length?'unavailable':readable.length===outputs.length?'available':'partial',
   forecast_availability:forecastSources.every(source=>source.status==='available')?'available':forecastSources.some(source=>source.status==='available')?'partial':'unavailable',
   sources:outputs,policy:'Firm-owned saved evidence only. Counts describe current saved records, not election probabilities, momentum, national coverage or continuously monitored changes. No global snapshot, sample fallback or recalculation is used.'};
 };
}
export const readFirmForecastEvidence=createFirmForecastEvidence();
