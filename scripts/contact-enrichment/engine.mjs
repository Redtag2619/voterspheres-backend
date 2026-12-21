import { businessCategories } from './categories.mjs';
const present=x=>typeof x==='string' && !!x.trim();
function host(url){
  try {
    const u=new URL(url);
    if(/^https?:$/.test(u.protocol)&&!u.username&&!u.password) return u.hostname.replace(/^www\./,'');
  } catch {}
  return '';
}
const fields=['phone','email'];
const key=(f,x)=>f==='phone'?x.replace(/\D/g,'').replace(/^1(?=\d{10}$)/,''):x.trim().toLowerCase();
const clean=s=>String(s??'').trim().toLowerCase().replace(/[^a-z0-9]/g,'');
function stats(rows){
  const phone=rows.filter(p=>present(p.phone)).length;
  const email=rows.filter(p=>present(p.email)).length;
  const both=rows.filter(p=>present(p.phone)&&present(p.email)).length;
  return {total:rows.length,phone,email,both,neither:rows.length-phone-email+both};
}
export function audit(m, evidence, live=null){
  if(!Array.isArray(evidence)||evidence.length>5000) throw Error('Expected evidence array of up to 5000 entries');
  const inventory=live??m.profiles;
  const index=new Map(), owners=new Map(), duplicates=[];
  const seen=new Map();
  for(const p of inventory){
    if(!index.has(p.external_id)) index.set(p.external_id,[]);
    index.get(p.external_id).push(p);
    for(const f of fields)if(present(p[f])) owners.set(f+key(f,p[f]),true);
  }
  const profiles=m.profiles.map(p=>{
    const matches=index.get(p.external_id)??[];
    const r=matches[0];
    const category=p.entity_type&&p.entity_type!=='business'?'organizations':businessCategories[p.external_id]??'review';
    let hold='';
    if(matches.length!==1) hold=matches.length?'duplicate ID':'missing ID';
    else if(live&&(r.source!==m.source||host(r.website)!==host(p.website)||![r.vendor_name,r.name].every(n=>clean(n)===clean(p.name))))hold='identity mismatch';
    else if(category==='review')hold='unmapped category';
    const row={external_id:p.external_id,name:p.name,category,website:p.website,source_url:p.source_url,checked_on:p.checked_on,hold};
    for(const f of fields)row[f]=hold?'':r[f]??'';
    for(const [field,val] of [['name',clean(p.name)],['domain',host(p.website)],...fields.filter(f=>present(row[f])).map(f=>[f,key(f,row[f])])]){
      if(!val) continue;
      const id=field+':'+val;
      if(seen.has(id))duplicates.push({field,first_id:seen.get(id),second_id:p.external_id});
      else seen.set(id,p.external_id);
    }
    return row;
  });
  const lookup=new Map(profiles.map(p=>[p.external_id,p]));
  const counts=new Map();
  for(const e of evidence){
    if(!e||typeof e!=='object'||!['external_id','field','value','source','checked_on','note','purpose'].every(k=>present(e[k])))throw Error('Malformed evidence entry');
    for(const k of [e.external_id+':'+e.field,e.field+key(e.field,e.value)])counts.set(k,(counts.get(k)??0)+1);
  }
  const preview=evidence.map(e=>{
    const p=lookup.get(e.external_id), original=m.profiles.find(x=>x.external_id===e.external_id);
    const f=e.field,v=e.value;
    let reason='';
    if(!p||p.hold) reason=p?.hold||'unknown ID';
    else if(!fields.includes(f))reason='unsupported field';
    else if(present(p[f])||present(original[f]))reason='already populated';
    else if(!e.source.startsWith('https://')||host(e.source)!==host(p.website))reason='source mismatch';
    else if(!/^\d{4}-\d{2}-\d{2}$/.test(e.checked_on)||!Number.isFinite(Date.parse(e.checked_on))||new Date(e.checked_on).toISOString().slice(0,10)!==e.checked_on||Date.parse(e.checked_on)>Date.now()) reason='invalid date';
    else if(e.purpose!==(p.category==='organizations'?'public_organization_inquiries':'general_business'))reason='restricted purpose';
    else if(f==='email'?!/^(info|contact|hello|office|sales|inquiries|general|support|team)@/i.test(v)||v.split('@').length!==2||v.split('@')[1].toLowerCase()!==host(p.website):!/^([2-9]\d{2})-(?!555)[2-9]\d{2}-\d{4}$/.test(v))reason='contact format or role';
    else if(owners.has(f+key(f,v))||counts.get(f+key(f,v))>1||counts.get(e.external_id+':'+f)>1)reason='shared or conflicting candidate';
    return {external_id:e.external_id,name:p?.name??'',field:f,value:reason?'':v,source:e.source,checked_on:e.checked_on,note:e.note,status:reason?'BLOCKED':'REVIEW',reason};
  });
  const usable=profiles.filter(p=>!p.hold);
  const queue=usable.filter(p=>!present(p.email)||!present(p.phone)).map(p=>({
    priority:!present(p.phone)&&!present(p.email)?1:2,...p,
    missing:fields.filter(f=>!present(p[f])).join(' + '),
    review_fields:preview.filter(e=>e.external_id===p.external_id&&e.status==='REVIEW').map(e=>e.field).join(' + ')
  })).sort((a,b)=>a.priority-b.priority||a.name.localeCompare(b.name));
  const summary={mode:live?'database read only':'manifest only',scope:profiles.length,held:profiles.length-usable.length,coverage:stats(usable),by_category:Object.fromEntries([...new Set(usable.map(p=>p.category))].map(c=>[c,stats(usable.filter(p=>p.category===c))])),queue:queue.length,duplicate_pairs:duplicates.length,review_fields:preview.filter(e=>e.status==='REVIEW').length,blocked:preview.filter(e=>e.status==='BLOCKED').length};
  return {summary,queue,preview,duplicates,holds:profiles.filter(p=>p.hold)};
}
export async function readInventory(client,m){
  await client.query('BEGIN READ ONLY');
  try{
    await client.query("SET LOCAL statement_timeout = '8s'");
    const result=await client.query('SELECT external_id,source,vendor_name,name,website,email,phone FROM public.vendors WHERE source=$1 OR external_id=ANY($2::text[]) LIMIT 10001',[m.source,m.profiles.map(p=>p.external_id)]);
    if(result.rows.length>10000)throw Error('Inventory too large');
    return result.rows;
  }finally{await client.query('ROLLBACK');}
}
