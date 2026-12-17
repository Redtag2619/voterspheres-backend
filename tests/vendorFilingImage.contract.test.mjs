import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {vendorFilingImage} from '../services/vendorFilingImage.js';
const number='202610199916201337';
test('recovered reference produces the fixed FEC image URL without losing digits',()=>{
 assert.deepEqual(vendorFilingImage({original_filing_image_number:number}),{filing_image_number:number,filing_image_url:'https://docquery.fec.gov/cgi-bin/fecimg/?'+number,filing_image_status:'available'});
});
test('missing, unsafe, numeric and conflicting references never produce a guessed link',()=>{
 for(const value of [null,undefined,'','javascript:alert(1)','https://other.test',202610199916201337,'123'])assert.equal(vendorFilingImage({original_filing_image_number:value}).filing_image_url,null);
 assert.equal(vendorFilingImage({image_number:number,original_filing_image_number:'202610199916201338'}).filing_image_status,'conflicting_references');
 assert.equal(vendorFilingImage({image_number:number,fec_image_number:number}).filing_image_status,'available');
});
test('recovery uses the publication winner and exact retained provider identity, never vendor-only matching',()=>{
 const source=fs.readFileSync(new URL('../services/vendorLinkedEvidence.js',import.meta.url),'utf8');
 for(const part of ['snapshot.scan_id=winner.scan_id','raw.scan_id=snapshot.scan_id','raw.record_id=snapshot.record_id',"raw.payload->>'sub_id'=snapshot.record_id","raw.payload->>'committee_id'=winner.committee_id","raw.payload->>'two_year_transaction_period'=($2::int)::text","BTRIM(raw.payload->>'recipient_name')=$1","jsonb_typeof(raw.payload->'image_number')='string'"])assert(source.includes(part),part);
 assert.match(source,/LIMIT 25 OFFSET \$3/);assert.doesNotMatch(source,/fetch\(|INSERT INTO|UPDATE public|ALTER TABLE/);
});
