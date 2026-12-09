import crypto from 'node:crypto';
export const LEDGER_POLICY='Read-only ledger projection of retained Schedule B provider records. Exact repeated observations may be grouped; different sub-IDs, changed payloads, filing versions and election cycles remain separate. No consultant linking, merged firm records, payment totals, amendment reconciliation or provider requests.';
export const requiredStorage={
 money_import_checkpoints:['lane','cycle','scope_key','active_scan_id','published_scan_id','published_at'],
 money_import_scans:['id','lane','cycle','scope_key','config','status','cutoff','pages','records','last_error','completed_at','updated_at'],
 money_import_records:['scan_id','record_id','digest','payload'],
 resumable_money_storage_version:['version']
};
const fail=code=>Object.assign(new Error(code),{code});
export function storageCompatibility(columns){
 const found=new Map();for(const r of columns){if(!found.has(r.table_name))found.set(r.table_name,new Set());found.get(r.table_name).add(r.column_name);}
 const missing=[];for(const [table,fields]of Object.entries(requiredStorage))for(const field of fields)if(!found.get(table)?.has(field))missing.push(table+'.'+field);
 return {compatible:!missing.length,missing,hold_table_available:['lane','cycle','scope_key','held_at','reason'].every(f=>found.get('money_import_scope_holds')?.has(f))};
}
function canonical(value){if(value===null||typeof value!=='object')return JSON.stringify(value);if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';}
export const payloadDigest=value=>crypto.createHash('sha256').update(canonical(value)).digest('hex');
function exactText(value,field,{optional=false}={}){
 if(value==null||value===''){if(optional)return null;throw fail('MISSING_'+field);}
 if(typeof value==='number'){if(!Number.isSafeInteger(value))throw fail('UNSAFE_'+field);throw fail('NONSTRING_'+field);}
 if(typeof value!=='string')throw fail('NONSTRING_'+field);return value;
}
const selected=['recipient_name','recipient_street_1','recipient_street_2','recipient_city','recipient_state','recipient_zip','recipient_committee_id','transaction_id','image_number','file_number','amendment_indicator','amendment_indicator_desc','amendment_version','is_amended','most_recent','report_type','report_year','memoed','memoed_subtotal','memo_text','back_reference_transaction_id','back_reference_schedule_name','line_number','line_number_label','disbursement_description','disbursement_purpose_category','filing_form','schedule_type'];
export function projectVendorRecord({record_id,payload,scan_id,source_digest},scope){
 if(scope.lane!=='vendors'||!Number.isInteger(Number(scope.cycle))||Number(scope.cycle)<2026||Number(scope.cycle)>2200||Number(scope.cycle)%2)throw fail('INVALID_VENDOR_LEDGER_SCOPE');
 if(!payload||typeof payload!=='object'||Array.isArray(payload))throw fail('INVALID_LEDGER_PAYLOAD');
 const id=exactText(payload.sub_id,'PROVIDER_SUB_ID');if(!/^\d+$/.test(id)||String(record_id)!==id)throw fail('LEDGER_RECORD_ID_MISMATCH');
 const committee=exactText(payload.committee_id,'COMMITTEE_ID');if(!/^C\d{8}$/.test(committee))throw fail('INVALID_COMMITTEE_ID');
 if(payload.two_year_transaction_period!=null&&Number(payload.two_year_transaction_period)!==Number(scope.cycle))throw fail('LEDGER_CYCLE_MISMATCH');
 const committees=scope.config?.committees;if(Array.isArray(committees)&&committees.length&&!committees.includes(committee))throw fail('LEDGER_COMMITTEE_SCOPE_MISMATCH');
 const amount=exactText(payload.disbursement_amount,'DISBURSEMENT_AMOUNT');if(!/^-?\d{1,16}(?:\.\d{1,2})?$/.test(amount))throw fail('INVALID_LEDGER_AMOUNT');
 const date=payload.disbursement_date==null?null:String(payload.disbursement_date).slice(0,10);
 if(date&&(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date))throw fail('INVALID_LEDGER_DATE');
 if(date&&(Number(date.slice(0,4))<Number(scope.cycle)-1||Number(date.slice(0,4))>Number(scope.cycle)))throw fail('LEDGER_DATE_OUTSIDE_TRANSACTION_PERIOD');
 const cutoff=scope.cutoff==null?null:String(scope.cutoff).slice(0,10);if(cutoff&&date&&date>cutoff)throw fail('LEDGER_DATE_AFTER_SCAN_CUTOFF');
 for(const field of ['transaction_id','image_number','file_number','recipient_zip','recipient_committee_id','report_year'])exactText(payload[field],field.toUpperCase(),{optional:true});
 const fields=Object.fromEntries(selected.map(k=>[k,payload[k]??null]));
 const version=payloadDigest(payload),key=JSON.stringify([Number(scope.cycle),committee,id]);
 return {...fields,cycle:Number(scope.cycle),committee_id:committee,sub_id:id,disbursement_date:date,amount,
  provider_record_key:key,source_payload_sha256:version,
  logical_transaction_reference:payload.transaction_id?JSON.stringify([Number(scope.cycle),committee,payload.transaction_id]):null,
  identity_status:'Reported payee; no verified firm or candidate linkage',
  review_flags:[...(date?[]:['transaction_date_missing']),...(payload.two_year_transaction_period==null?['provider_transaction_period_not_returned']:[]),...(!payload.transaction_id?['transaction_id_missing']:[]),...(!payload.recipient_name?['payee_name_missing']:[])],
  observations:[{scan_id:String(scan_id),scope_key:scope.scope_key,stored_record_id:String(record_id),stored_source_digest:source_digest||null,cutoff:cutoff||null}]};
}
export function groupExactObservations(records){
 const versions=new Map();for(const record of records){const key=JSON.stringify([record.provider_record_key,record.source_payload_sha256]);
  if(!versions.has(key))versions.set(key,structuredClone(record));else versions.get(key).observations.push(...structuredClone(record.observations));}
 return [...versions.values()];
}
export async function readLedgerPage(client,scope,{limit=25,after=null}={}){
 if(!Number.isInteger(limit)||limit<1||limit>100||typeof scope.published_scan_id!=='string'||!scope.published_scan_id)throw fail('INVALID_LEDGER_PAGE');
 if(after!==null&&(typeof after!=='string'||!/^\d+$/.test(after)))throw fail('INVALID_LEDGER_CURSOR');
 const rows=(await client.query(`SELECT scan_id::text,record_id,digest AS source_digest,payload FROM public.money_import_records
 WHERE scan_id=$1 AND ($2::text IS NULL OR record_id>$2) ORDER BY record_id LIMIT $3`,[scope.published_scan_id,after,limit+1])).rows;
 const visible=rows.slice(0,limit),records=[],issues=[];
 for(const row of visible){try{records.push(projectVendorRecord(row,scope));}catch(e){issues.push({scan_id:String(row.scan_id),record_id:String(row.record_id),code:e.code||'LEDGER_RECORD_INVALID'});}}
 return {records,issues,rows_examined:visible.length,has_more:rows.length>limit,next_cursor:rows.length>limit?String(visible.at(-1).record_id):null,
  order:'Stored record_id lexical order, not date or amount order. Cursor is valid for this published scan only.'};
}
export async function inspectVendorLedger(client,{cycles=[2026,2028,2030],limit=25,maxScopes=12}={}){
 if(!Array.isArray(cycles)||!cycles.length||cycles.length>8||cycles.some(n=>!Number.isInteger(n)||n<2026||n>2200||n%2)||!Number.isInteger(limit)||limit<1||limit>100||!Number.isInteger(maxScopes)||maxScopes<1||maxScopes>25)throw fail('INVALID_LEDGER_PREVIEW_OPTIONS');
 await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 try{
  await client.query("SET LOCAL statement_timeout='30s'");await client.query("SET LOCAL lock_timeout='3s'");
  const columns=(await client.query(`SELECT table_name,column_name,data_type FROM information_schema.columns WHERE table_schema='public' AND table_name=ANY($1::text[])`,[[...Object.keys(requiredStorage),'money_import_scope_holds']])).rows;
  const storage=storageCompatibility(columns);if(!storage.compatible)return {ok:false,storage,cycles,policy:LEDGER_POLICY};
  const version=(await client.query('SELECT version FROM public.resumable_money_storage_version ORDER BY version')).rows.map(r=>Number(r.version));
  if(version.length!==1||version[0]!==1)return {ok:false,storage:{...storage,compatible:false,version},cycles,policy:LEDGER_POLICY};
  const storageSizes=(await client.query(`SELECT c.relname AS table_name,pg_total_relation_size(c.oid)::text AS total_bytes,
 stats.n_live_tup::text AS estimated_live_rows FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 LEFT JOIN pg_stat_user_tables stats ON stats.relid=c.oid WHERE n.nspname='public' AND c.relname=ANY($1::text[])`,[Object.keys(requiredStorage)])).rows;
  const scopes=(await client.query(`SELECT c.lane,c.cycle,c.scope_key,c.active_scan_id::text,c.published_scan_id::text,c.published_at,
 p.status AS published_status,p.lane AS published_lane,p.cycle AS published_cycle,p.scope_key AS published_scope_key,
 p.config,p.cutoff::text,p.pages AS published_pages,p.records AS published_records,p.completed_at,
 a.status AS active_status,a.last_error AS active_last_error,a.updated_at AS active_updated_at
 FROM public.money_import_checkpoints c
 LEFT JOIN public.money_import_scans p ON p.id=c.published_scan_id
 LEFT JOIN public.money_import_scans a ON a.id=c.active_scan_id
 WHERE c.lane='vendors' AND c.cycle=ANY($1::int[]) ORDER BY c.cycle,c.scope_key LIMIT $2`,[cycles,maxScopes+1])).rows;
  const truncated=scopes.length>maxScopes;const selectedScopes=scopes.slice(0,maxScopes);
  const holds=storage.hold_table_available?(await client.query("SELECT cycle,scope_key,held_at,reason FROM public.money_import_scope_holds WHERE lane='vendors' AND cycle=ANY($1::int[])",[cycles])).rows:[];
  const output=[],records=[],issues=[];
  for(const scope of selectedScopes){
   const hold=holds.find(h=>Number(h.cycle)===Number(scope.cycle)&&h.scope_key===scope.scope_key);
   const entry={...scope,hold_status:!storage.hold_table_available?'unknown':hold?'held':'no_stored_hold',hold:hold||null,ledger_sample:null};
   if(scope.published_scan_id){
    if(scope.published_status!=='completed'||scope.published_lane!=='vendors'||Number(scope.published_cycle)!==Number(scope.cycle)||scope.published_scope_key!==scope.scope_key||scope.config?.lane!=='vendors'||Number(scope.config?.cycle)!==Number(scope.cycle)||scope.config?.key!==scope.scope_key||!Array.isArray(scope.config?.committees)||!(scope.config.national===true&&scope.scope_key==='national'&&scope.config.committees.length===0||scope.config.national===false&&scope.config.committees.length>0&&scope.scope_key==='committees:'+scope.config.committees.join(','))){entry.issue='PUBLICATION_POINTER_REQUIRES_REVIEW';issues.push({cycle:scope.cycle,scope_key:scope.scope_key,code:entry.issue});}
    else{entry.ledger_sample=await readLedgerPage(client,scope,{limit});records.push(...entry.ledger_sample.records);issues.push(...entry.ledger_sample.issues);delete entry.ledger_sample.records;}
   }
   output.push(entry);
  }
  return {ok:!issues.length,storage,storage_sizes:storageSizes,storage_size_note:'Shared tables contain all import lanes, not vendors alone. Row estimates are PostgreSQL statistics, not exact counts.',cycles,scopes:output,scope_list_truncated:truncated,cycles_without_returned_vendor_scopes:cycles.filter(c=>!output.some(s=>Number(s.cycle)===c)),
   record_versions:groupExactObservations(records),issues,
   summary:{scope_rows_returned:output.length,published_scope_samples:output.filter(s=>s.ledger_sample).length,source_observations:records.length,grouped_record_versions:groupExactObservations(records).length},
   coverage_note:'Bounded samples of retained published vendor scans only. Not a complete vendor inventory, filing reconciliation, fresh provider check or nationwide coverage certification. Scopes may overlap; counts must not be added to estimate payments. Holds are reported and never cleared.',policy:LEDGER_POLICY};
 }finally{await client.query('ROLLBACK');}
}
