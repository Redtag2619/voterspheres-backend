import {createHash} from 'node:crypto';

export const STAGES = ['lead','prospect','qualified','proposal','won','lost'];
export const POLICY = 'Linked source records remain research evidence. Creating an opportunity does not verify identity, spending, clients or relationships. Latest information is checked when opened or refreshed; no background monitoring is implied.';
export const failure = (statusCode,message) => Object.assign(new Error(message),{statusCode});
export function id(value) {
  if (!/^[1-9]\d{0,9}$/.test(String(value ?? '')) || !Number.isSafeInteger(Number(value)) || Number(value)>2147483647) throw failure(400,'Invalid record ID.');
  return Number(value);
}
export function text(value,max=500) {
  if (typeof value !== 'string' || value.length>max) throw failure(400,`Text must be at most ${max} characters.`);
  return value.trim();
}
export function parsePayeeReference(key){
  let pair;try{pair=JSON.parse(text(key,500));}catch{throw failure(400,'Invalid payee reference.');}
  if(!Array.isArray(pair)||pair.length!==2||!Number.isInteger(pair[0])||pair[0]<1900||pair[0]>2200||pair[0]%2||typeof pair[1]!=='string'||!pair[1].trim()||pair[1].length>200)throw failure(400,'Invalid payee name or transaction period.');
  return pair;
}
export function reference(input={}) {
  const kind = input.kind;
  if(kind==='vendor_payee')return {kind,key:JSON.stringify(parsePayeeReference(input.key))};
  if (!['candidate','consultant','vendor','directory'].includes(kind)) throw failure(400,'Invalid source type.');
  const key = kind==='directory' ? text(input.key,200) : String(id(input.key));
  if (!key || kind==='directory' && !/^web:[a-z0-9.-]+$/.test(key)) throw failure(400,'Invalid directory reference.');
  return {kind,key};
}
export function digest(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
export function changes(before={},after={}) {
  return [...new Set([...Object.keys(before),...Object.keys(after)])].sort()
    .filter(key=>JSON.stringify(before[key]??null)!==JSON.stringify(after[key]??null))
    .map(field=>({field,before:before[field]??null,after:after[field]??null}));
}
const common=['external_id','name','full_name','firm_name','vendor_name','state','state_code','office','district','party','election_year','election_type','campaign_status','status','category','website','email','contact_email','press_email','phone','services','capabilities','coverage_area','city','postal_code','address','address_line1','address_line2','bio','fec_candidate_id','campaign_committee_id','campaign_committee_name','source','contact_source','contact_source_url','source_updated_at','last_imported_at','last_contact_update','contact_status','contact_confidence','contact_verified','contact_verified_at','updated_at','research_date','contact_status','location_note','sources'];
const profileFields=['campaign_website','official_website','office_address','campaign_address','phone','email','chief_of_staff_name','campaign_manager_name','finance_director_name','political_director_name','press_contact_name','press_contact_email','source_label','contact_source_url','contact_confidence','is_verified','verified_at','updated_at','facebook_url','x_url','instagram_url','youtube_url','linkedin_url','tiktok_url'];
export function sourceFields(row,profile=null) {
  const result={};
  for(const key of common) if(row[key]!==undefined) result[key]=row[key];
  if(profile) for(const key of profileFields) if(profile[key]!==undefined) result[`profile.${key}`]=profile[key];
  return result;
}
export function safeWebsite(value) {
  try { const u=new URL(value);return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password?u.href:null; } catch {return null;}
}
export function sourceLinks(ref,fields) {
  const query=new URLSearchParams();
  const links=[];
  if(ref.kind==='vendor_payee'){
    const [cycle,name]=parsePayeeReference(ref.key);
    links.push({label:'Reported payee research in Vendor Network',url:'/vendors?'+new URLSearchParams({q:name,cycle:String(cycle),opportunity_payee_key:ref.key})});
  } else if(ref.kind==='candidate') {
    query.set('record_id',ref.key);
    if(fields.fec_candidate_id) query.set('candidate_id',fields.fec_candidate_id);
    if(fields.election_year) query.set('cycle',String(fields.election_year));
    links.push({label:'Candidate research',url:'/candidates?'+query});
  } else if(ref.kind==='consultant') links.push({label:'Consultant profile and relationships',url:'/consultants/'+ref.key});
  else if(ref.kind==='vendor') links.push({label:'Vendor research',url:'/vendors?opportunity_vendor_id='+ref.key});
  else links.push({label:'Direct mail directory and filing evidence',url:'/consultant-intel?directory_id='+encodeURIComponent(ref.key)});
  const website=safeWebsite(fields['profile.campaign_website']||fields.website);
  if(website)links.push({label:'Listed website',url:website});
  if(ref.kind==='candidate'&&/^[PHS][A-Z0-9]{8}$/.test(fields.fec_candidate_id||'')) links.push({label:'FEC candidate record',url:'https://www.fec.gov/data/candidate/'+fields.fec_candidate_id+'/'});
  return links;
}
