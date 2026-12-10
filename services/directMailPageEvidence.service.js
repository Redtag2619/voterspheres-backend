import fs from 'node:fs';
import crypto from 'node:crypto';
const canonical=x=>x===null||typeof x!=='object'?JSON.stringify(x):Array.isArray(x)?'['+x.map(canonical).join(',')+']':'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';
const digest=x=>crypto.createHash('sha256').update(canonical(x)).digest('hex');
export const PAGE_EVIDENCE_POLICY='Saved Schedule B name-query hits. Firm identities unresolved. Records are not verified firm payments, candidate relationships, mailing counts, reconciled spending or complete activity.';
const bad=()=>Object.assign(new Error('Invalid evidence query'),{code:'INVALID_DIRECTORY_EVIDENCE_QUERY',statusCode:400});
export function createPageEvidenceReader(snapshot){
 const {snapshot_sha256,...body}=snapshot;
 if(snapshot_sha256!==digest(body)||snapshot.schema_version!==1||!Array.isArray(snapshot.firms)||!Array.isArray(snapshot.records))throw Error('DIRECTORY_EVIDENCE_SNAPSHOT_INVALID');
 const firms=new Map(snapshot.firms.map(f=>[f.directory_id,f]));
 if(firms.size!==snapshot.firms.length||new Set(snapshot.records.map(r=>r.version_id)).size!==snapshot.records.length||snapshot.records.some(r=>!Array.isArray(r.directory_ids)||r.directory_ids.some(id=>!firms.has(id))))throw Error('DIRECTORY_EVIDENCE_SNAPSHOT_INVALID');
 return function read(input={}){
  const allowed=['firm','q','committee','from','through','page','limit'];if(Object.keys(input).some(k=>!allowed.includes(k)))throw bad();
  const str=(k,max)=>{const v=input[k]??'';if(typeof v!=='string'||v.length>max)throw bad();return v.trim();};
  const firm=str('firm',200),q=str('q',200).toLowerCase(),committee=str('committee',9).toUpperCase(),from=str('from',10),through=str('through',10);
  if(!firms.has(firm)||committee&&!/^C\d{8}$/.test(committee))throw bad();
  for(const d of [from,through])if(d&&(!/^\d{4}-\d{2}-\d{2}$/.test(d)||!Number.isFinite(Date.parse(d))||new Date(d).toISOString().slice(0,10)!==d))throw bad();
  if(from&&through&&from>through)throw bad();
  function integer(k,fallback,max){const v=input[k]??String(fallback);if(!/^\d+$/.test(String(v)))throw bad();const n=Number(v);if(!Number.isSafeInteger(n)||n<1||n>max)throw bad();return n;}
  const page=integer('page',1,100000),limit=integer('limit',25,50);
  const rows=snapshot.records.filter(r=>r.directory_ids.includes(firm)&&(!q||String(r.fields.recipient_name||'').toLowerCase().includes(q))&&(!committee||r.fields.committee_id===committee)&&(!from||r.fields.disbursement_date&&r.fields.disbursement_date>=from)&&(!through||r.fields.disbursement_date&&r.fields.disbursement_date<=through));
  return {ok:true,snapshot_sha256,audit_sha256:snapshot.audit_sha256,cutoff:snapshot.cutoff,cycles:snapshot.cycles,firm:structuredClone(firms.get(firm)),identity_status:'unresolved',total_provider_versions:rows.length,page,limit,has_more:page*limit<rows.length,records:structuredClone(rows.slice((page-1)*limit,page*limit)),policy:PAGE_EVIDENCE_POLICY};
 };
}
let reader;
export function getDirectMailPageEvidence(input){if(!reader)reader=createPageEvidenceReader(JSON.parse(fs.readFileSync(new URL('../data/directMailPageEvidence.json',import.meta.url),'utf8')));return reader(input);}
