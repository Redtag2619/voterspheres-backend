import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
export class Stop extends Error{constructor(code){super(code);this.code=code;}}
export const check=(ok,code)=>{if(!ok)throw new Stop(code);};
export const sha=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const pin='8e584a1ad30a4dcbc67054cc04a9973c64d7ac22227841479b89cbd4436648dd';
export async function loadPrior(root){
 const p=join(root,'scripts','contact-enrichment','coverage5b.mjs');
 const normalized=readFileSync(p,'utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
 check(createHash('sha256').update(normalized).digest('hex')===pin,'PHASE5B_MODULE_PIN_MISMATCH');
 const prior=await import(pathToFileURL(p).href);
 let deps;try{deps=prior.repositoryDependencies();}catch{throw new Stop('PHASE5B_MANIFEST_REVIEW_REQUIRED');}
 check(deps.items.length===1000&&deps.items.filter(x=>x.category==='consultants').length===305,'CURATED_BASELINE_SCOPE_CHANGED');
 return {prior,deps};
}
export const protection=()=>({authorized_to_write:false,application_files_changed:0,database_writes:0,records_inserted:0,records_updated:0,records_merged:0,records_deleted:0,identity_links_written:0,fec_records_changed:0,opportunities_changed:0,provider_requests:0,outreach_authorized:false,independent_service_qualification_verified:false,contact_delivery_verified:false,availability_verified:false,rankings_created:0,endpoint_deployed:false});
export const SQL=Object.freeze({
 catalog:`SELECT pc.relname AS table_name,a.attname AS column_name,pg_catalog.format_type(a.atttypid,NULL) AS data_type,
   pc.relkind,pc.relrowsecurity,pc.relforcerowsecurity,
   EXISTS (SELECT 1 FROM pg_catalog.pg_inherits i WHERE i.inhrelid=pc.oid OR i.inhparent=pc.oid) AS inherited
   FROM pg_catalog.pg_class pc JOIN pg_catalog.pg_namespace pn ON pn.oid=pc.relnamespace
   JOIN pg_catalog.pg_attribute a ON a.attrelid=pc.oid
   WHERE pn.nspname='public' AND pc.relname IN ('vendors','consultants')
     AND pc.relkind IN ('r','p','v','m','f') AND a.attnum>0 AND NOT a.attisdropped
   ORDER BY pc.relname,a.attnum LIMIT 1001`,
 readonly:'SHOW transaction_read_only',
 marketplace:`SELECT id::text AS id,name,firm_name,website
   FROM public.consultants ORDER BY id LIMIT 50001`
});
const scoped=name=>/^(?:firm|tenant|workspace|organization|organisation|org|account|owner|user|client|team|customer|created_by|updated_by)(?:_?id)?$/i.test(name)||/(?:tenant|workspace|firm|organization|organisation|org|account|owner|user|client|team|customer)_id/i.test(name);
const textTypes=new Set(['text','character varying','character']);
export function assertCatalog(rows,{marketplace}){
 check(Array.isArray(rows)&&rows.length<=1000,'CATALOG_LIMIT');
 const relation=(name,required)=>{
  const cols=rows.filter(r=>r.table_name===name);
  check(cols.length&&cols.every(c=>c.relkind==='r'&&c.relrowsecurity===false&&c.relforcerowsecurity===false&&c.inherited===false&&typeof c.column_name==='string'&&!scoped(c.column_name)),name==='vendors'?'VENDOR_SCOPE_REVIEW_REQUIRED':'MARKETPLACE_SCOPE_REVIEW_REQUIRED');
  check(new Set(cols.map(c=>c.column_name)).size===cols.length&&required.every(c=>cols.some(x=>x.column_name===c)),'REQUIRED_CATALOG_COLUMNS_MISSING');
  return cols;
 };
 relation('vendors',['id','external_id','source','vendor_name','name','website','email','phone','category','notes','updated_at']);
 if(marketplace){
  const cols=relation('consultants',['id','name','firm_name','website']);
  check(['smallint','integer','bigint','uuid'].includes(cols.find(c=>c.column_name==='id').data_type),'CONSULTANT_ID_TYPE_REVIEW_REQUIRED');
  check(['name','firm_name','website'].every(n=>textTypes.has(cols.find(c=>c.column_name===n).data_type)),'CONSULTANT_IDENTITY_COLUMN_TYPE_REVIEW_REQUIRED');
 }
}
