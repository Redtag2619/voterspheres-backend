import {createHash} from 'node:crypto';
const fail=message=>Object.assign(new Error(message),{code:'SOURCED_VENDOR_IMPORT_BLOCKED'});
const sha=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function website(value){try{const u=new URL(value);if(!['https:','http:'].includes(u.protocol)||u.username||u.password||!u.hostname.includes('.')||/(^|\.)example(?:\.|$)/i.test(u.hostname))throw Error();return u;}catch{throw fail('Invalid sourced website.');}}
const host=value=>{try{return website(value).hostname.toLowerCase().replace(/^www\./,'');}catch{return '';}};
const name=value=>String(value||'').trim().toLowerCase();
export function validateSourcedVendorManifest(manifest){
 if(manifest.version!==1||manifest.source!=='sourced_company_directory'||!['canonical_business_profiles_only','canonical_public_entity_profiles_only'].includes(manifest.profile_scope)||!Array.isArray(manifest.profiles)||!manifest.profiles.length||manifest.profiles.length>1000)throw fail('Invalid import manifest.');
 const ids=new Set(),domains=new Set();
 for(const p of manifest.profiles){
  const entityType=p.entity_type||'business';
  if(!['business','political_committee','website_identified_organization'].includes(entityType))throw fail('Unsupported public profile type.');
  if(entityType==='political_committee'){
   if(manifest.profile_scope!=='canonical_public_entity_profiles_only'||typeof p.committee_id!=='string'||!/^C\d{8}$/.test(p.committee_id)||p.identity_source_url!==`https://www.fec.gov/data/committee/${p.committee_id}/`||p.external_id!==`directory:fec:${p.committee_id}`||p.category!=='Political organization'||p.contact_purpose!=='public_organization_inquiries')throw fail('Committee identity, type and official registration must agree.');
  }else if(entityType==='website_identified_organization'){
   if(manifest.profile_scope!=='canonical_public_entity_profiles_only'||p.external_id!=='directory:organization:'+host(p.website)||p.committee_id||p.identity_basis!=='official_organization_website'||p.identity_source_url!==p.source_url||p.category!=='Political organization'||p.contact_purpose!=='public_organization_inquiries')throw fail('Website organization identity and source must agree.');
  }else if(p.external_id!=='directory:web:'+host(p.website)||p.committee_id||p.identity_source_url||p.category==='Political organization')throw fail('Business identity cannot carry committee references.');
  if(typeof p.name!=='string'||!p.name.trim()||p.name.length>300||ids.has(p.external_id)||domains.has(host(p.website))||p.fec_identity_status!=='not_linked')throw fail('Invalid or duplicate contact profile.');
  website(p.website);website(p.source_url);if(host(p.website)!==host(p.source_url)||!/^2026-12-(17|18|20|21)$/.test(p.checked_on))throw fail('Source or checked date requires review.');
  if(p.email!==null&&(typeof p.email!=='string'||!/^[^\s@<>?]+@[^\s@<>?]+\.[^\s@<>?]+$/.test(p.email)))throw fail('Invalid published email.');
  if(p.phone!==null&&(typeof p.phone!=='string'||!/^\+?[0-9(). -]{7,30}$/.test(p.phone)))throw fail('Invalid published phone.');
  for(const field of ['website','email','phone'])if(p[field]&&p.field_sources?.[field]!==p.source_url)throw fail('Missing field source.');
  ids.add(p.external_id);domains.add(host(p.website));
 }
 return manifest;
}
export function sourcedVendorImportPlan(manifest,existing){
 validateSourcedVendorManifest(manifest);if(!Array.isArray(existing)||existing.length>10000)throw fail('Vendor inventory exceeds preview budget.');
 const actions=manifest.profiles.map(profile=>{
  const exact=existing.filter(row=>row.external_id===profile.external_id);
  if(exact.length>1)return {external_id:profile.external_id,name:profile.name,action:'conflict',reason:'Duplicate external ID'};
  if(exact.length)return {external_id:profile.external_id,name:profile.name,action:exact[0].source===manifest.source?'preserve_existing':'conflict',existing_id:exact[0].id,reason:'Existing record is never overwritten'};
  const collisions=existing.filter(row=>name(row.vendor_name||row.name)===name(profile.name)||host(row.website)&&host(row.website)===host(profile.website));
  return {external_id:profile.external_id,name:profile.name,action:collisions.length?'conflict':'insert',collision_ids:collisions.map(r=>r.id)};
 });
 return {manifest_sha256:sha(manifest),plan_sha256:sha({manifest,existing}),actions,inserts:actions.filter(a=>a.action==='insert').length,preserved:actions.filter(a=>a.action==='preserve_existing').length,conflicts:actions.filter(a=>a.action==='conflict').length};
}
export async function runSourcedVendorImport(pool,manifest,{apply=false,expectedPlan}={}){
 validateSourcedVendorManifest(manifest);if(apply&&!/^[a-f0-9]{64}$/.test(expectedPlan||''))throw fail('Apply requires the reviewed preview plan hash.');
 const client=await pool.connect();let done=false;
 try{
  await client.query(apply?'BEGIN ISOLATION LEVEL SERIALIZABLE':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await client.query("SET LOCAL statement_timeout='8s'");await client.query("SET LOCAL lock_timeout='2s'");await client.query("SET LOCAL idle_in_transaction_session_timeout='30s'");
  if(apply)await client.query('LOCK TABLE public.vendors IN SHARE ROW EXCLUSIVE MODE');
  const required=['id','external_id','source','vendor_name','name','website','email','phone','status','category','contract_value','notes','source_updated_at','last_imported_at','created_at','updated_at'];
  const columns=(await client.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='vendors'")).rows.map(r=>r.column_name);
  if(columns.includes('firm_id'))throw fail('Firm-scoped vendor storage requires a separately scoped import.');
  if(required.some(column=>!columns.includes(column)))throw fail('Vendor schema does not support this import. No migration is run automatically.');
  const existing=(await client.query('SELECT id,external_id,source,vendor_name,name,website,email,phone,updated_at FROM public.vendors ORDER BY id LIMIT 10001')).rows;
  const plan=sourcedVendorImportPlan(manifest,existing);
  if(apply){
   if(plan.plan_sha256!==expectedPlan)throw fail('Vendor data or manifest changed. Run a fresh preview.');
   if(plan.conflicts)throw fail('Unresolved company conflicts block the whole import.');
   for(const action of plan.actions.filter(a=>a.action==='insert')){
    const p=manifest.profiles.find(p=>p.external_id===action.external_id);
    const provenance=JSON.stringify({directory_profile:p.external_id,source_url:p.source_url,field_sources:p.field_sources,checked_on:p.checked_on,contact_delivery_verified:false,fec_identity_status:'not_linked',...(p.entity_type==='website_identified_organization'?{entity_type:p.entity_type,identity_basis:p.identity_basis,identity_source_url:p.identity_source_url,contact_purpose:p.contact_purpose}:{}),...(p.entity_type==='political_committee'?{entity_type:p.entity_type,committee_id:p.committee_id,identity_source_url:p.identity_source_url,contact_purpose:p.contact_purpose}:{})});
    const result=await client.query(`INSERT INTO public.vendors(external_id,vendor_name,name,source,website,email,phone,status,category,contract_value,notes,source_updated_at,last_imported_at,created_at,updated_at)
     VALUES($1,$2,$2,'sourced_company_directory',$3,$4,$5,'research',$8,NULL,$6,$7::date,NOW(),NOW(),NOW()) RETURNING id`,[p.external_id,p.name,p.website,p.email,p.phone,provenance,p.checked_on,['political_committee','website_identified_organization'].includes(p.entity_type)?'Political organization':'Political services']);
    if(result.rows.length!==1)throw fail('Insert was not confirmed.');action.inserted_id=result.rows[0].id;
   }
  }
  await client.query(apply?'COMMIT':'ROLLBACK');done=true;
  return {ok:true,mode:apply?(manifest.profile_scope==='canonical_public_entity_profiles_only'?'inserted_sourced_contact_profiles':'inserted_sourced_company_profiles'):'preview',...plan,records_inserted:apply?plan.inserts:0,existing_records_changed:0,opportunities_changed:0,fec_records_changed:0};
 }catch(error){if(!done)await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
}
