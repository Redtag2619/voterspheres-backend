import fs from 'node:fs';import {createHash} from 'node:crypto';
const review=JSON.parse(fs.readFileSync(new URL('../data/vendorContactRecoveryReview.json',import.meta.url),'utf8'));
const raw=fs.readFileSync(new URL('../data/directMailDirectory.json',import.meta.url));
const current=JSON.parse(raw),hash=createHash('sha256').update(raw).digest('hex');
if(hash!==review.catalog_sha256){console.error(JSON.stringify({ok:false,code:'DIRECTORY_CHANGED',note:'Directory changed since review. Rebuild the preview before importing.',records_changed:0},null,2));process.exitCode=1;}
else{
 const ids=new Set(current.items.map(r=>r.directory_id));
 if(review.items.some(r=>!ids.has(r.directory_id)||r.approved_for_import!==false))throw Error('Invalid recovery preview.');
 console.log(JSON.stringify({ok:true,mode:'source_backed_contact_preview',profiles:review.items.length,with_website:review.items.filter(r=>r.website).length,with_email:review.items.filter(r=>r.email).length,with_phone:review.items.filter(r=>r.phone).length,source_researched_at:current.researched_at,possible_name_matches:review.items.reduce((n,r)=>n+r.matched_name_candidates.length,0),approved_imports:0,records_changed:0,note:'Preview only. Exact normalized names are candidates, not company identity verification. No database connection, imports, overwrites or provider calls.'},null,2));
}
