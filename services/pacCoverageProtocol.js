import crypto from 'node:crypto';
import {scopeConfig,pageUrl,validatePage,parseFecMoneyJson} from './fecMoneyProtocol.js';
export {parseFecMoneyJson};
export const PAC_SCOPE='Positive, non-memo itemized receipts with contributor committee IDs, classified as other-political-committee receipts (F3 line 11C) to candidate-linked authorized House/Senate committees. Not independent expenditures, a reconciliation of amendments, or certification of filing completeness.';
export const fail=code=>Object.assign(new Error(code),{code});
export function options(args){
 const out={cycles:[2026],pages:20,requests:40,ids:[],apply:false,restart:false};
 for(const arg of args){if(arg==='--apply'){out.apply=true;continue;}if(arg==='--restart'){out.restart=true;continue;}const m=arg.match(/^--(cycles|pages|requests|ids)=(.+)$/);if(!m)throw fail('INVALID_PAC_ARGUMENT');
 if(m[1]==='cycles'){out.cycles=[...new Set(m[2].split(',').map(Number))];if(out.cycles.length>8||out.cycles.some(n=>!Number.isInteger(n)||n<2026||n>2200||n%2))throw fail('INVALID_PAC_CYCLES');}
 else if(m[1]==='ids'){out.ids=[...new Set(m[2].split(','))];if(out.ids.length>20||out.ids.some(id=>!/^H[A-Z0-9]{8}$|^S[A-Z0-9]{8}$/.test(id)))throw fail('INVALID_PAC_IDS');}
 else {out[m[1]]=Number(m[2]);if(!Number.isInteger(out[m[1]])||out[m[1]]<1||out[m[1]]>100)throw fail('INVALID_PAC_BUDGET');}}
 if(out.restart&&!out.ids.length)throw fail('PAC_RESTART_REQUIRES_EXPLICIT_IDS');
 return out;
}
export function committeeUrl(job,key,page=1){const url=new URL(`https://api.open.fec.gov/v1/candidate/${job.candidate_id}/committees/`);for(const [k,v]of Object.entries({api_key:key,cycle:job.cycle,per_page:100,page,sort:'committee_id'}))url.searchParams.set(k,v);return url;}
export function committeePage(job,data){
 const pages=Number(data?.pagination?.pages);if(!Array.isArray(data?.results)||!Number.isInteger(pages)||pages<0||data.results.length>100||(pages===0&&data.results.length))throw fail('INVALID_PAC_COMMITTEE_PAGE');
 const committees=[];for(const row of data.results){
  if(!/^C\d{8}$/.test(row.committee_id||''))throw fail('INVALID_PAC_COMMITTEE_ID');
  const linked=[row.candidate_id,...(Array.isArray(row.candidate_ids)?row.candidate_ids:[])].filter(Boolean);
  if(!linked.includes(job.candidate_id))throw fail('PAC_COMMITTEE_LINK_REQUIRES_REVIEW');
  if(['P','A'].includes(row.designation)){if(linked.some(id=>id!==job.candidate_id))throw fail('PAC_AMBIGUOUS_COMMITTEE_LINK');committees.push(row.committee_id);}
 }
 return {pages,committees,received:data.results.length,fingerprint:crypto.createHash('sha256').update(JSON.stringify(data.results)).digest('hex')};
}
export function receiptPage(job,data){
 const committee=job.state.committees[job.state.committeeIndex||0];
 const config=scopeConfig({lane:'donors',cycle:Number(job.cycle),committees:[committee]});
 const validated=validatePage(config,{cutoff:job.cutoff,cursor:job.state.cursor||{}},data);
 const records=[];for(const record of validated.records){const p=record.payload;
  if(p.memoed===true||String(p.memoed).toLowerCase()==='true'||p.memoed_subtotal===true||String(p.memoed_subtotal).toLowerCase()==='true')continue;
  if(!/^C\d{8}$/.test(p.contributor_committee_id||p.contributor_id||''))continue;
  if(!/(11c|other political committee)/i.test(String(p.line_number||p.line_number_label||'')))throw fail('PAC_LINE_SCOPE_MISMATCH');
  if(!/^(?:0*[1-9]\d*|0)(?:\.\d{1,2})?$/.test(String(p.contribution_receipt_amount)))continue;
  if(/^0+(?:\.0{1,2})?$/.test(String(p.contribution_receipt_amount)))continue;
  records.push({...record,committee,contributor:p.contributor_committee_id||p.contributor_id,name:String(p.contributor_name||'Committee name unavailable'),amount:String(p.contribution_receipt_amount)});
 }
 return {...validated,records};
}
export function receiptUrl(job,key){const committee=job.state.committees[job.state.committeeIndex||0];const url=pageUrl(scopeConfig({lane:'donors',cycle:Number(job.cycle),committees:[committee]}),{cutoff:job.cutoff,cursor:job.state.cursor||{}},key);url.searchParams.set('line_number','F3-11C');return url;}
