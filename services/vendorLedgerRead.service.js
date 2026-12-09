import {projectVendorRecord,storageCompatibility,requiredStorage} from './vendorTransactionLedger.js';
export const LEDGER_READ_POLICY='Observed national Schedule B archive records only. Collection may be partial and records are not reconciled payments, verified firms, current clients or complete mailing activity. No financial totals or automatic firm/candidate linkage.';
const fail=(code,statusCode=400)=>Object.assign(new Error(code),{code,statusCode});
const fold=v=>String(v??'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase();
function text(v,max=100){if(v==null)return '';if(typeof v!=='string'||v.length>max)throw fail('INVALID_LEDGER_QUERY');return v.trim();}
export function ledgerQuery(input={}){
 const raw=input.cycle??'2026';if(!/^\d{4}$/.test(String(raw)))throw fail('INVALID_LEDGER_CYCLE');const cycle=Number(raw);
 if(cycle<2026||cycle>2200||cycle%2)throw fail('INVALID_LEDGER_CYCLE');
 const limit=Number(input.limit??25);if(!Number.isInteger(limit)||limit<1||limit>50)throw fail('INVALID_LEDGER_LIMIT');
 const q=text(input.q),cursor=text(input.cursor,1500);return {cycle,limit,q,folded:fold(q),cursor};
}
export function encodeLedgerCursor({scan,after,cycle,folded}){return Buffer.from(JSON.stringify({v:1,scan,after,cycle,q:folded})).toString('base64url');}
export function decodeLedgerCursor(token,scope,query){
 if(!token)return null;let value;try{if(!/^[A-Za-z0-9_-]+$/.test(token))throw Error();value=JSON.parse(Buffer.from(token,'base64url').toString('utf8'));}catch{throw fail('INVALID_LEDGER_CURSOR');}
 if(value.v!==1||typeof value.after!=='string'||!/^\d+$/.test(value.after))throw fail('INVALID_LEDGER_CURSOR');
 if(value.scan!==scope.scan_id)throw fail('LEDGER_SCAN_CHANGED',409);
 if(value.cycle!==query.cycle||value.q!==query.folded)throw fail('LEDGER_CURSOR_FILTER_MISMATCH');return value.after;
}
const flag=v=>typeof v==='boolean'||typeof v==='string'?v:null;
const safe=(v,max=500)=>typeof v==='string'?v.slice(0,max):null;
export function publicLedgerRecord(r){return {record_key:r.provider_record_key,source_payload_sha256:r.source_payload_sha256,cycle:r.cycle,committee_id:r.committee_id,sub_id:r.sub_id,transaction_id:r.transaction_id,
 amount:r.amount,date:r.disbursement_date,recipient:{name:safe(r.recipient_name),street_1:safe(r.recipient_street_1),street_2:safe(r.recipient_street_2),city:safe(r.recipient_city),state:safe(r.recipient_state),zip:safe(r.recipient_zip)},
 description:safe(r.disbursement_description,2000),image_number:r.image_number,file_number:r.file_number,report_type:safe(r.report_type,80),
 amendment_indicator:safe(r.amendment_indicator,80),amendment_indicator_desc:safe(r.amendment_indicator_desc,200),is_amended:flag(r.is_amended),most_recent:flag(r.most_recent),memoed:flag(r.memoed),memoed_subtotal:flag(r.memoed_subtotal),
 review_flags:r.review_flags,identity_status:r.identity_status,filing_review_status:'Filing version and amendment chain not reconciled'};}
function publicCoverage(cycle,row,holds,holdKnown){
 const status=row?.active_status||'not_started';let archive;
 if(status==='publishing')archive='archive_finished_unpublished';else if(status==='paused')archive='partial';else if(status==='completed')archive='archive_finished';else if(['not_available_yet','no_data','not_started','abandoned'].includes(status))archive=status;else archive='unknown';
 return {cycle,archive_status:archive,collection_error_present:Boolean(row?.active_last_error),staged_records:String(row?.active_records??0),pages:Number(row?.active_pages||0),cutoff:row?.active_cutoff||null,updated_at:row?.active_updated_at||null,
 publication_status:row?.published_scan_id?'published_pointer_exists':'not_published',hold_status:!holdKnown?'unknown':holds.some(h=>Number(h.cycle)===cycle)?'held':'no_stored_hold',
 note:'Counts are stored provider records for this national scan, not unique economic payments or all vendors. Unavailable or empty periods are not a verified zero.'};
}
async function context(client){
 const names=[...Object.keys(requiredStorage),'election_cycles','money_import_scope_holds'];
 const cols=(await client.query("SELECT table_name,column_name,data_type FROM information_schema.columns WHERE table_schema='public' AND table_name=ANY($1::text[])",[names])).rows;
 const compat=storageCompatibility(cols);if(!compat.compatible||!cols.some(c=>c.table_name==='election_cycles'&&c.column_name==='is_selectable'))return {available:false};
 const versions=(await client.query('SELECT version FROM public.resumable_money_storage_version ORDER BY version')).rows;
 if(versions.length!==1||Number(versions[0].version)!==1)return {available:false};
 const cycles=(await client.query('SELECT cycle_year FROM public.election_cycles WHERE is_selectable=TRUE AND cycle_year>=2026 AND cycle_year<=2200 AND MOD(cycle_year,2)=0 ORDER BY cycle_year LIMIT 100')).rows.map(r=>Number(r.cycle_year));
 const rows=(await client.query(`SELECT c.cycle,c.active_scan_id::text,c.published_scan_id::text,
 a.id::text AS scan_id,a.lane,a.cycle AS scan_cycle,a.scope_key,a.config,a.status AS active_status,a.pages AS active_pages,a.records AS active_records,a.cutoff::text AS active_cutoff,a.updated_at AS active_updated_at,a.last_error AS active_last_error
 FROM public.money_import_checkpoints c LEFT JOIN public.money_import_scans a ON a.id=c.active_scan_id
 WHERE c.lane='vendors' AND c.scope_key='national' AND c.cycle=ANY($1::int[]) ORDER BY c.cycle`,[cycles])).rows;
 const holds=compat.hold_table_available?(await client.query("SELECT cycle FROM public.money_import_scope_holds WHERE lane='vendors' AND cycle=ANY($1::int[])",[cycles])).rows:[];
 return {available:true,cycles,rows,holds,holdKnown:compat.hold_table_available};
}
async function readonly(pool,work){
 const client=await pool.connect();try{
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await client.query("SET LOCAL statement_timeout='5s'");await client.query("SET LOCAL lock_timeout='2s'");return await work(client);
 }catch(e){if(e.code==='57014')throw fail('LEDGER_READ_TIMEOUT',503);throw e;}
 finally{await client.query('ROLLBACK').catch(()=>{});client.release();}
}
export async function getVendorLedgerCoverage(pool){return readonly(pool,async client=>{
 const c=await context(client);if(!c.available)return {ok:true,available:false,code:'LEDGER_STORAGE_UNAVAILABLE',cycles:[],policy:LEDGER_READ_POLICY};
 return {ok:true,available:true,scope:'national',checked_at:new Date().toISOString(),cycles:c.cycles.map(year=>publicCoverage(year,c.rows.find(r=>Number(r.cycle)===year),c.holds,c.holdKnown)),policy:LEDGER_READ_POLICY};
});}
export async function getVendorLedgerTransactions(pool,input={}){
 const query=ledgerQuery(input);
 return readonly(pool,async client=>{
  const c=await context(client);if(!c.available)return {ok:true,available:false,code:'LEDGER_STORAGE_UNAVAILABLE',records:[],policy:LEDGER_READ_POLICY};
  if(!c.cycles.includes(query.cycle))throw fail('LEDGER_CYCLE_NOT_SELECTABLE');
  const scope=c.rows.find(r=>Number(r.cycle)===query.cycle),coverage=publicCoverage(query.cycle,scope,c.holds,c.holdKnown);
  if(coverage.hold_status!=='no_stored_hold'||!scope?.scan_id||!['paused','publishing','completed'].includes(scope.active_status))return {ok:true,available:true,cycle:query.cycle,coverage,records:[],examined:0,has_more:false,next_cursor:null,issues_count:0,scope_note:'No browsable retained national scan for this period.',policy:LEDGER_READ_POLICY};
  if(scope.active_scan_id!==scope.scan_id||scope.lane!=='vendors'||Number(scope.scan_cycle)!==query.cycle||scope.scope_key!=='national'||scope.config?.national!==true||scope.config?.lane!=='vendors'||Number(scope.config?.cycle)!==query.cycle||scope.config?.key!=='national'||!Array.isArray(scope.config?.committees)||scope.config.committees.length)throw fail('LEDGER_SCOPE_REQUIRES_REVIEW',409);
  const after=decodeLedgerCursor(query.cursor,scope,query);
  const rows=(await client.query(`SELECT scan_id::text,record_id,digest AS source_digest,payload FROM public.money_import_records WHERE scan_id=$1 AND ($2::text IS NULL OR record_id>$2) ORDER BY record_id LIMIT $3`,[scope.scan_id,after,251])).rows;
  const records=[];let examined=0,issues=0,last=null;
  for(const raw of rows.slice(0,250)){
   examined++;last=String(raw.record_id);let p;
   try{p=projectVendorRecord(raw,{lane:'vendors',cycle:query.cycle,scope_key:'national',config:scope.config,cutoff:scope.active_cutoff});}catch{issues++;continue;}
   if(query.folded.split(/\s+/).filter(Boolean).every(word=>fold(p.recipient_name).includes(word)))records.push(publicLedgerRecord(p));
   if(records.length===query.limit)break;
  }
  const hasMore=examined<rows.length;
  if(hasMore&&!/^\d+$/.test(last||''))throw fail('LEDGER_RECORD_CURSOR_REQUIRES_REVIEW',409);
  return {ok:true,available:true,cycle:query.cycle,scan_id:scope.scan_id,coverage,records,examined,issues_count:issues,has_more:hasMore,
   next_cursor:hasMore?encodeLedgerCursor({scan:scope.scan_id,after:last,cycle:query.cycle,folded:query.folded}):null,
   search_scope:'Payee-name search over at most 250 retained records per request. Continue through archive windows for further matches. Not a complete national firm search or verified identity match.',
   field_note:'Long payee/address fields are limited to 500 characters; descriptions to 2000. Original payloads remain retained.',policy:LEDGER_READ_POLICY};
 });
}
