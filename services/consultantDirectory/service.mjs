import {fileURLToPath} from 'node:url';
import {withVendorRead} from '../vendorReadBudget.js';
import {loadPrior, SQL, assertCatalog, check} from './prior.mjs';
import {buildCanonicalDirectory,pageDirectory} from './canonical.mjs';
import {SPECIALTIES,loadQualificationLayer,decorateQualifications} from './qualifications.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
let dependencyPromise;
function dependencies(){
 if(!dependencyPromise)dependencyPromise=loadPrior(root).catch(error=>{dependencyPromise=undefined;throw error;});
 return dependencyPromise;
}
export function parseDirectoryFilters(query={}){
 const fail=()=>{throw Object.assign(new Error('INVALID_DIRECTORY_FILTER'),{statusCode:400});};
 if(!query||typeof query!=='object'||Array.isArray(query)||Object.keys(query).some(k=>!['q','contact','limit','offset','specialty','evidence'].includes(k)))fail();
 const q=query.q??'',contact=query.contact??'all';
 if(typeof q!=='string'||q.length>120||!['all','complete','partial','missing'].includes(contact))fail();
 const numeric=(v,def,min,max)=>{
  if(v===undefined)return def;
  if(typeof v!=='string'||!/^\d{1,5}$/.test(v))fail();
  const n=Number(v);if(n<min||n>max)fail();return n;
 };
 const specialty=query.specialty,evidence=query.evidence;
 if(specialty!==undefined&&(typeof specialty!=='string'||(specialty!=='all'&&!Object.hasOwn(SPECIALTIES,specialty))))fail();
 if(evidence!==undefined&&!['all','documented','unreviewed'].includes(evidence))fail();
 return {q:q.trim(),contact,limit:numeric(query.limit,25,1,100),offset:numeric(query.offset,0,0,10000),...(specialty!==undefined?{specialty}:{}),...(evidence!==undefined?{evidence}:{})};
}
// Testable via injected validated manifest dependencies, never accepts these from HTTP.
export function createDirectoryReader({load=dependencies,loadQualifications=loadQualificationLayer}={}){
 return async function read(pool,query){
  const filters=parseDirectoryFilters(query);
  const {prior,deps}=await load();
  return withVendorRead(pool,async client=>{
   await client.query(prior.SQL.timezone);
   check((await client.query(SQL.readonly)).rows[0]?.transaction_read_only==='on','READ_ONLY_TRANSACTION_NOT_CONFIRMED');
   assertCatalog((await client.query(SQL.catalog)).rows,{marketplace:false});
   const d=buildCanonicalDirectory(prior,deps,(await client.query(prior.SQL.inventory)).rows);
   const qualification=decorateQualifications(d,await loadQualifications(root,prior,deps));
   const specialty=filters.specialty??'all',evidence=filters.evidence??'all';
   if(qualification.summary.status!=='available'&&(specialty!=='all'||evidence!=='all'))throw Object.assign(new Error('QUALIFICATION_LAYER_UNAVAILABLE'),{code:'QUALIFICATION_LAYER_UNAVAILABLE'});
   const eligible=qualification.cards.filter(r=>(specialty==='all'||r.qualification_profile.specialties.includes(specialty))&&(evidence==='all'||r.qualification_profile.status===evidence));
   const p=pageDirectory({...d,cards:eligible},filters);
   const counts=d.summary.live_contact_presence;
   return {ok:true,source:'sourced_company_directory',mode:'canonical_consultant_directory',
    results:p.items,total:p.total,unfiltered_total:d.cards.length,limit:p.limit,offset:p.offset,has_more:p.has_more,
    held_profiles:d.held.length,qualification_summary:qualification.summary,summary:{...counts,partial:counts.at_least_one-counts.both},
    professional_qualification_verified:false,availability_verified:false,contact_delivery_verified:false,ranked:false};
  });
 };
}
export const getCanonicalConsultantDirectory=createDirectoryReader();
