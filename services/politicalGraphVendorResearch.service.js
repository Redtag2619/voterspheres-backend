import {createHash} from 'node:crypto';
import {pool} from '../db/pool.js';
import {withVendorRead} from './vendorReadBudget.js';
import {vendorSpendReadSql} from './vendorSpendRead.js';
const SAMPLE_LIMIT=120;
export const PUBLIC_VENDOR_GRAPH_SQL=`SELECT vendor_name,payee_name,cycle,payee_state,payee_city,committee_id,committee_name,disbursement_date,source_updated_at,
 LEFT(purpose,1000) AS purpose,to_jsonb(r)->>'image_number' AS image_number
 FROM vendor_fec_spend_read r
 WHERE ($1::text='' OR cycle::text=$1) AND NULLIF(TRIM(vendor_name),'') IS NOT NULL
 ORDER BY disbursement_date DESC NULLS LAST,cycle DESC,vendor_name,committee_id,payee_name,payee_state,payee_city,purpose
 LIMIT $2`;
const text=v=>typeof v==='string'?v.trim():typeof v==='number'?String(v):'';
export function publicVendorGraph(rows,cycle='') {
 const groups=new Map();
 for(const row of rows.slice(0,SAMPLE_LIMIT)) {
  const year=text(row.cycle),name=text(row.vendor_name),state=/^[A-Z]{2}$/.test(text(row.payee_state))?text(row.payee_state):'';
  if(!name||!/^\d{4}$/.test(year)||Number(year)%2||Number(year)<1900||Number(year)>2200||(cycle&&year!==cycle))continue;
  const key=JSON.stringify([year,name,state]);
  if(!groups.has(key))groups.set(key,{year,name,state,records:[]});
  groups.get(key).records.push({committee_id:text(row.committee_id),committee_name:text(row.committee_name),reported_payee:text(row.payee_name),purpose:text(row.purpose),disbursement_date:row.disbursement_date||null,source_updated_at:row.source_updated_at||null,image_number:text(row.image_number)});
 }
 const root='public-fec-vendor-research';const nodes=[],edges=[];
 if(groups.size)nodes.push({id:root,label:'Public FEC vendor research',type:'organization',state:'National',risk:'Not assessed',meta:{cycle:cycle||null,data_scope:'Shared public research',summary:'Saved FEC payee-name groups. These records do not establish a vendor relationship with your firm. The sample is bounded and does not represent complete coverage.'}});
 for(const [key,g] of groups){
  const id='public-fec-payee-'+createHash('sha256').update(key).digest('hex');
  const image=g.records.find(x=>/^\d{10,30}$/.test(x.image_number))?.image_number;
  nodes.push({id,label:g.name+' · FEC '+g.year,type:'vendor',state:g.state||'Not recorded',risk:'Not assessed',meta:{cycle:g.year,state:g.state,data_scope:'Shared public FEC research',identity_status:'Unresolved reported payee-name group',source:'FEC Schedule B — saved published records',summary:'A reported payee-name group, not a verified unique company or a client relationship. Geography is the reported payee address state. Source rows are not deduplicated payment counts or spending totals.',sample_source_rows:g.records.length,source_rows:g.records.slice(0,5),source_rows_shown:Math.min(g.records.length,5),source_rows_truncated:g.records.length>5,...(image?{image_number:image}:{})}});
  edges.push({id:root+'-'+id,source:root,target:id,type:'public_research_group',label:'included in public FEC research',meta:{basis:'Saved public source records only; no firm relationship implied',cycle:g.year}});
 }
 return {nodes,edges,source:{source:'public_fec_vendor_research',status:'available',records:groups.size,sampled_source_rows:Math.min(rows.length,SAMPLE_LIMIT),sample_limit:SAMPLE_LIMIT,sample_truncated:rows.length>SAMPLE_LIMIT,note:'Bounded sample of saved published FEC rows, not complete vendor coverage, unique payments or spending totals.'}};
}
export function createPublicVendorGraphReader(db=pool,withRead=withVendorRead,wrap=vendorSpendReadSql){
 return async function read(cycle=''){
  if(cycle&&(!/^\d{4}$/.test(cycle)||Number(cycle)%2||Number(cycle)<1900||Number(cycle)>2200))throw Error('Invalid recorded election cycle.');
  try {const rows=await withRead(db,async client=>(await client.query(wrap(PUBLIC_VENDOR_GRAPH_SQL),[cycle,SAMPLE_LIMIT+1])).rows);return publicVendorGraph(rows,cycle);}
  catch {return {nodes:[],edges:[],source:{source:'public_fec_vendor_research',status:'unavailable',records:null,note:'Saved FEC vendor research could not be read. No substitute records were used.'}};}
 };
}
export const readPublicVendorGraph=createPublicVendorGraphReader();
