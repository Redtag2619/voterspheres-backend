import crypto from 'node:crypto';
const stable=value=>JSON.stringify(value,(_key,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
export const combinedScope='committees:C00547349,C00884288,C00916395';
export const replacementScopes=['C00547349','C00884288','C00916395'].map(id=>'committees:'+id);
export const oldScan='d7e919a7-de76-4dff-b9ca-72f52cc7f785';
export async function supersessionSnapshot(client){
 const r=await client.query(`SELECT c.lane,c.cycle,c.scope_key,c.active_scan_id,c.published_scan_id,c.published_at,c.needs_scores,
 s.status,s.cursor,s.pages,s.records::text,s.last_error,s.updated_at,s.cutoff::text,
 p.status AS published_status,p.cutoff::text AS published_cutoff,
 h.held_at,h.reason AS hold_reason
 FROM money_import_checkpoints c LEFT JOIN money_import_scans s ON s.id=c.active_scan_id
 LEFT JOIN money_import_scans p ON p.id=c.published_scan_id
 LEFT JOIN money_import_scope_holds h ON h.lane=c.lane AND h.cycle=c.cycle AND h.scope_key=c.scope_key
 WHERE c.lane='donors' AND c.cycle=2026 AND c.scope_key=ANY($1::text[]) ORDER BY c.scope_key`,[[combinedScope,...replacementScopes]]);
 return JSON.parse(JSON.stringify(r.rows));
}
export function protections(rows,evidence=null){
 const old=rows.find(r=>r.scope_key===combinedScope);
 if(!old||old.active_scan_id!==oldScan||!old.held_at||old.status!=='paused'||old.last_error!=='FEC_REQUEST_FAILED'||old.needs_scores)return false;
 if(evidence){
  if(evidence.version!==1||stable(old)!==stable(evidence.old))return false;
 }
 return replacementScopes.every(scope=>{const r=rows.find(x=>x.scope_key===scope);const prev=evidence?.replacements?.find(x=>x.scope_key===scope);
  return r&&r.published_scan_id&&r.published_at&&r.published_status==='completed'&&!r.last_error&&!r.needs_scores
   && /^\d{4}-\d{2}-\d{2}$/.test(r.published_cutoff||'')
   && r.published_cutoff>=old.cutoff && r.published_cutoff>=(old.published_cutoff||old.cutoff)
   && (!evidence||(prev&&r.published_cutoff>=prev.published_cutoff));});
}
export function previewSupersession(rows){
 if(!protections(rows))throw Object.assign(new Error('Completed replacement publications and unchanged held failure required'),{code:'SUPERSESSION_PROTECTION_FAILED'});
 const evidence={version:1,old:rows.find(r=>r.scope_key===combinedScope),replacements:replacementScopes.map(scope=>rows.find(r=>r.scope_key===scope))};
 return {evidence,plan:crypto.createHash('sha256').update(stable(evidence)).digest('hex')};
}
export async function acknowledgedMoneyFailure(client,row){
 if(row.lane!=='donors'||Number(row.cycle)!==2026||row.scope_key!==combinedScope||!row.held_at||row.last_error!=='FEC_REQUEST_FAILED')return false;
 const exists=await client.query("SELECT to_regclass('public.money_failure_supersessions') AS relation");
 if(!exists.rows[0]?.relation)return false;
 const result=await client.query('SELECT evidence FROM public.money_failure_supersessions WHERE old_scan_id=$1',[oldScan]);
 if(!result.rows[0]?.evidence)return false;
 return protections(await supersessionSnapshot(client),result.rows[0].evidence);
}
export const acknowledgmentSchema=`CREATE TABLE IF NOT EXISTS public.money_failure_supersessions (
 old_scan_id uuid PRIMARY KEY,
 acknowledged_at timestamptz NOT NULL DEFAULT NOW(),
 reason text NOT NULL CHECK(length(trim(reason))>0),
 plan text NOT NULL,
 evidence jsonb NOT NULL
)`;
