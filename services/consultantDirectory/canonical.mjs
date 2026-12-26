// Pure canonical view and advisory identity resolution. No database mutations or automatic link.
import {check} from './prior.mjs';
const present=v=>typeof v==='string'&&v.trim()!=='';
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const normalizeName=v=>present(v)?v.normalize('NFKC').toLowerCase().trim().replace(/\s+/g,' '):null;
const hostOf=(v,prior)=>{const safe=prior.publicStartingUrl(v);return safe?new URL(safe).hostname.replace(/^www\./,'').toLowerCase():null;};
const validId=v=>/^(?:[0-9]{1,30}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(String(v));
const date=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v?v:null;
const contactCounts=rows=>{const p=rows.filter(r=>present(r.phone)).length,e=rows.filter(r=>present(r.email)).length,b=rows.filter(r=>present(r.phone)&&present(r.email)).length;return {total:rows.length,phone:p,email:e,both:b,at_least_one:p+e-b,neither:rows.length-p-e+b,website:rows.filter(r=>present(r.website)).length};};
export function manifestSeed(deps,prior){
 const seed=deps.items.filter(x=>x.category==='consultants');
 check(seed.length===305&&seed.every(x=>x.profile&&(x.profile.entity_type??'business')==='business'&&typeof x.profile.external_id==='string'&&x.profile.external_id.startsWith('directory:web:')&&x.profile.fec_identity_status==='not_linked'),'CURATED_SCOPE_MISMATCH');
 const resources=seed.map(({profile:p,batch})=>({external_id:p.external_id,name:p.name,website:p.website,batch,source_date:date(p.checked_on),profile:p,host:hostOf(p.website,prior),name_key:normalizeName(p.name)})).sort((a,b)=>cmp(a.external_id,b.external_id));
 for(const k of ['external_id','name_key','host'])check(resources.every(x=>x[k])&&new Set(resources.map(x=>x[k])).size===resources.length,'CURATED_IDENTITY_COLLISION');
 for(const r of resources)check(r.external_id==='directory:web:'+r.host,'CURATED_HOST_ID_MISMATCH');
 return resources;
}
// The existing Phase 5B audit validates entire pinned inventory, including
// identity, website, contact syntax and provenance. Any hold withholds the profile.
export function buildCanonicalDirectory(prior,deps,rows){
 check(Array.isArray(rows)&&rows.length<=10000,'VENDOR_SCAN_LIMIT');
 const seed=manifestSeed(deps,prior);
 let audit;try{audit=prior.buildAudit(deps,rows,prior.options(['--scope=all','--category=consultants']));}catch{check(false,'VENDOR_BASELINE_RECONCILIATION_REQUIRED');}
 check(audit.records.length===305&&audit.by_category.consultants.total===305,'CURATED_AUDIT_SCOPE_MISMATCH');
 const byId=new Map(rows.filter(r=>r.source==='sourced_company_directory').map(r=>[r.external_id,r]));
 const reports=new Map(audit.records.map(r=>[r.external_id,r]));
 const cards=[],held=[];
 for(const s of seed){
  const r=byId.get(s.external_id),a=reports.get(s.external_id);
  check(r&&a&&validId(r.id)&&String(a.id)===String(r.id),'LIVE_DIRECTORY_ID_MISMATCH');
  if(a.hold_reasons.length){held.push({directory_key:s.external_id,vendor_id:String(r.id),name:s.name,reasons:[...new Set(a.hold_reasons)].sort()});continue;}
  const notes=JSON.parse(r.notes_text);
  const url=prior.publicStartingUrl(r.website);
  check(url&&a.website.status==='manifest_match_unverified','CANONICAL_WEBSITE_NOT_RECONCILED');
  const sourceUrls={website:prior.publicStartingUrl(notes.field_sources.website)};
  const phone=a.phone_state==='present_format_ok'?r.phone:null;
  const email=a.email_state==='present_format_ok'?r.email:null;
  for(const [k,v] of [['phone',phone],['email',email]])if(v){sourceUrls[k]=prior.publicStartingUrl(notes.field_sources[k]);check(sourceUrls[k],'CONTACT_PROVENANCE_MISSING');}
  // Directory source date is a manifest observation; it is not a contact delivery or availability check.
  cards.push({directory_key:s.external_id,vendor_id:String(r.id),name:s.name,website:url,phone,email,
    source:'sourced_company_directory',directory_source_url:prior.publicStartingUrl(s.profile.source_url),directory_source_date:s.source_date,
    contact_source_urls:sourceUrls,category:'Political consulting resource',specialties:[],state:null,service_area:null,
    directory_review_status:'curated_identity_metadata_reconciled',professional_qualification_status:'review_required',
    availability_status:'not_confirmed',contact_delivery_status:'not_verified',fec_link_status:'not_established_by_directory',
    contact_status:phone&&email?'complete':phone||email?'partial':'missing'});
 }
 check(cards.length+held.length===305,'DIRECTORY_RECONCILIATION_FAILURE');
 check(held.length===audit.by_category.consultants.research_holds,'DIRECTORY_HOLD_RECONCILIATION_FAILURE');
 return {seed,cards,held,inventory_sha256:audit.inventory_sha256,summary:{canonical_resources:305,visible_readthrough_profiles:cards.length,held_profiles:held.length,
   live_contact_presence:contactCounts(cards),note:'Read-through candidates only; no professional endorsement, state/service area inference, availability or FEC attribution.'}};
}
// Page contract for eventual authenticated resource route. A true empty filter
// result is distinct from upstream failures; callers must propagate errors.
export function pageDirectory(directory,{q='',limit=25,offset=0,contact='all'}={}){
 check(directory&&Array.isArray(directory.cards)&&typeof q==='string'&&q.length<=120&&Number.isInteger(limit)&&limit>=1&&limit<=100&&Number.isInteger(offset)&&offset>=0&&offset<=10000&&['all','complete','partial','missing'].includes(contact),'INVALID_RESOURCE_FILTER');
 const query=normalizeName(q);
 const filtered=directory.cards.filter(x=>(contact==='all'||x.contact_status===contact)&&(!query||normalizeName(x.name).includes(query)));
 filtered.sort((a,b)=>cmp(normalizeName(a.name),normalizeName(b.name))||cmp(a.directory_key,b.directory_key));
 const items=filtered.slice(offset,offset+limit).map(x=>structuredClone(x));
 return {ok:true,mode:'curated_directory_readthrough_preview',total:filtered.length,unfiltered_total:directory.cards.length,limit,offset,items,has_more:offset+items.length<filtered.length,
   held_profiles:directory.held.length,marketplace_publication_authorized:false,not_ranked:true,availability_verified:false};
}
