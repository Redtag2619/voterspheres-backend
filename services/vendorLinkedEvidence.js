import {vendorFilingImage} from './vendorFilingImage.js';
import {vendorSpendReadSql} from './vendorSpendRead.js';
import {withVendorRead} from './vendorReadBudget.js';
const fail=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
export function linkedEvidenceQuery(input={}){
 if(Object.keys(input).some(key=>!['vendor','cycle','cursor'].includes(key)))throw fail('Invalid evidence parameters.');
 const vendor=input.vendor,cycle=String(input.cycle??'');
 if(typeof vendor!=='string'||!vendor.trim()||vendor.length>500||!/^\d{4}$/.test(cycle)||Number(cycle)<2026||Number(cycle)>2200||Number(cycle)%2)throw fail('A saved vendor name and valid election cycle are required.');
 let cursor=null;
 if(input.cursor){try{if(typeof input.cursor!=='string'||input.cursor.length>2500||!/^[A-Za-z0-9_-]+$/.test(input.cursor))throw Error();cursor=JSON.parse(Buffer.from(input.cursor,'base64url').toString());if(cursor.vendor!==vendor||cursor.cycle!==cycle||!Number.isSafeInteger(cursor.offset)||cursor.offset<0||cursor.offset>1000000||!/^[a-f0-9]{32}$/.test(cursor.signature))throw Error();}catch{throw fail('Invalid evidence cursor. Reload evidence.');}}
 return {vendor,cycle:Number(cycle),offset:cursor?.offset||0,cursor};
}
export async function readVendorLinkedEvidence(pool,input){
 const q=linkedEvidenceQuery(input);
 return withVendorRead(pool,async db=>{
  const {rows}=await db.query(vendorSpendReadSql(`
   , linked_vendor_rows AS MATERIALIZED (
    SELECT to_jsonb(r) AS payload FROM vendor_fec_spend_read r WHERE vendor_name=$1 AND cycle=$2
   ), linked_vendor_metadata AS (
    SELECT COUNT(*)::int AS total,md5(COALESCE(string_agg(md5(payload::text),'' ORDER BY payload::text),'')) AS signature FROM linked_vendor_rows
   )
   SELECT total,signature,COALESCE((SELECT jsonb_agg(page.payload || jsonb_build_object('original_filing_image_number',image.image_number) ORDER BY page.payload::text) FROM
    (SELECT payload FROM linked_vendor_rows ORDER BY payload::text LIMIT 25 OFFSET $3) page
    LEFT JOIN LATERAL (
     SELECT MIN(raw.payload->>'image_number') AS image_number
     FROM vendor_winners winner
     JOIN public.money_vendor_snapshots snapshot ON snapshot.scan_id=winner.scan_id
       AND snapshot.committee_id=winner.committee_id
       AND snapshot.record_id=page.payload->>'transaction_id'
     JOIN public.money_import_records raw ON raw.scan_id=snapshot.scan_id AND raw.record_id=snapshot.record_id
     WHERE winner.cycle=$2 AND winner.committee_id=page.payload->>'committee_id' AND winner.scan_id IS NOT NULL
       AND snapshot.payload->>'vendor_name'=$1
       AND snapshot.payload->>'transaction_id'=page.payload->>'transaction_id'
       AND raw.payload->>'sub_id'=snapshot.record_id
       AND raw.payload->>'committee_id'=winner.committee_id
       AND raw.payload->>'two_year_transaction_period'=($2::int)::text
       AND BTRIM(raw.payload->>'recipient_name')=$1
       AND jsonb_typeof(raw.payload->'image_number')='string'
       AND raw.payload->>'image_number' ~ '^[0-9]{10,30}$'
     HAVING COUNT(DISTINCT raw.payload->>'image_number')=1
    ) image ON TRUE),'[]'::jsonb) AS records
   FROM linked_vendor_metadata
  `,'optimized'),[q.vendor,q.cycle,q.offset]);
  const value=rows[0];if(!value||!Number.isInteger(value.total)||!Array.isArray(value.records)||!/^[a-f0-9]{32}$/.test(value.signature))throw fail('Invalid saved evidence response.',503);
  if(q.cursor&&q.cursor.signature!==value.signature)throw fail('Saved spending records changed. Reload evidence.',409);
  // Fail closed if a database result contradicts the requested source scope.
  if(value.records.some(r=>r.vendor_name!==q.vendor||Number(r.cycle)!==q.cycle))throw fail('Saved evidence scope mismatch.',503);
  const next=q.offset+value.records.length,hasMore=next<value.total;
  if(hasMore&&!value.records.length)throw fail('Invalid evidence window.',503);
  const fields=['vendor_name','payee_name','committee_id','committee_name','state','payee_state','payee_city','payee_zip','purpose','category','amount','disbursement_date','cycle','transaction_id','source','source_updated_at','image_number','fec_image_number'];
  return {ok:true,source:'published_vendor_spending',scope:{vendor:q.vendor,cycle:q.cycle},total_saved_rows:value.total,records:value.records.map(r=>({...Object.fromEntries(fields.filter(k=>Object.hasOwn(r,k)).map(k=>[k,r[k]])),...vendorFilingImage(r)})),has_more:hasMore,next_cursor:hasMore?Buffer.from(JSON.stringify({vendor:q.vendor,cycle:String(q.cycle),offset:next,signature:value.signature})).toString('base64url'):null,
   note:'Saved rows from the publication-selection logic used by Vendor Network spending. Exact stored vendor name and cycle; all saved states and categories. Rows may include amendments or duplicates and are not reconciled payments. Aggregate storage may lack original filing images. No provider import was run.'};
 });
}
