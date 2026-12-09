import {getDirectMailRecoveredEvidence} from './directMailRecoveredEvidence.js';
import fs from 'node:fs';
const catalog=JSON.parse(fs.readFileSync(new URL('../data/directMailDirectory.json',import.meta.url),'utf8'));
const text=value=>String(value??'').trim();
const fold=value=>text(value).normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
function integer(value,fallback,max){if(value===undefined||value==='')return fallback;const n=Number(value);if(!Number.isInteger(n)||n<1||n>max)throw Object.assign(new Error('Invalid directory pagination'),{statusCode:400,code:'INVALID_DIRECTORY_QUERY'});return n;}
export function getDirectMailDirectory(input={}){
 const page=integer(input.page,1,10000),limit=integer(input.limit,100,100);
 const search=text(input.search??input.q??'');
 if(search.length>200)throw Object.assign(new Error('Search must be at most 200 characters'),{statusCode:400,code:'INVALID_DIRECTORY_QUERY'});
 const words=fold(search).split(/\s+/).filter(Boolean);
 const rows=catalog.items.filter(row=>words.every(word=>fold(row.name+' '+row.firm_name).includes(word))&&
  (!text(input.state)||fold(row.state||'Not reported')===fold(input.state))&&
  (!text(input.category)||fold(row.category)===fold(input.category))&&
  (!text(input.contact)||fold(row.contact_status)===fold(input.contact)))
 .sort((a,b)=>a.name.localeCompare(b.name));
 return {ok:true,source:'curated_official_website',researched_at:catalog.researched_at,total:rows.length,page,limit,
 results:structuredClone(rows.slice((page-1)*limit,page*limit)).map(row=>({...row,recovered_fec_evidence:getDirectMailRecoveredEvidence(row.directory_id)})),
 policy:'Sourced public directory listings, not a complete national census or proof of current operating availability. No FEC identity, candidate relationship, spending, contact delivery or influence verification is implied.'};
}
