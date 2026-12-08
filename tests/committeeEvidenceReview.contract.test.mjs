import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {COMMITTEE_EVIDENCE_CTE,markEvidenceReview} from '../services/committeeEvidenceReview.js';
test('reviewed totals and scores are withheld while raw source input remains unchanged',()=>{
 const row={total_amount:'33425.00',exposure_score:69,evidence_review_required:true,candidate_count:2};
 const copy=structuredClone(row),result=markEvidenceReview(row);
 assert.equal(result.total_amount,null);assert.equal(result.exposure_score,null);assert.equal(result.candidate_count,2);assert.deepEqual(row,copy);
 assert.equal(markEvidenceReview({total_amount:'10.00'}).total_amount,'10.00');
});
test('grouping preserves association FEC IDs and source row IDs; full payload and committee/cycle delimit groups',()=>{
 const sql=COMMITTEE_EVIDENCE_CTE;
 assert.match(sql,/WHERE r.cycle=\$1/);assert.match(sql,/TRIM\(committee_id\),source,source_payload,total_amount/);
 assert.match(sql,/fec_candidate_id/);assert.match(sql,/ARRAY_AGG\(id ORDER BY id\)/);
 assert.match(sql,/ELSE 'unmatched-row:'\|\|id::text/);
 assert.doesNotMatch(sql,/DELETE|UPDATE|INSERT/);
 assert.match(sql,/k.transaction_count>1/);
});
test('dashboard and profile share grouping before limits and do not relabel grouped amounts verified',()=>{
 const source=fs.readFileSync(new URL('../services/darkMoneyExposure.service.js',import.meta.url),'utf8');
 assert.match(source,/\$\{COMMITTEE_EVIDENCE_CTE\}, base AS/);
 assert.match(source,/\$\{COMMITTEE_EVIDENCE_CTE\} SELECT r/);
 assert.equal((source.match(/FROM evidence_rows r/g)||[]).length,2);
 assert.match(source,/markEvidenceReview\(unifiedRow\(legacy, linked\)\)/);
 assert.match(source,/evidence_review_required\)\?null:totalAmount/);
});
async function importer(pool,fetchImpl){
 const source=fs.readFileSync(new URL('../services/consultantImport.service.js',import.meta.url),'utf8').replace(/^import pool from .*;\n/,'').replace(/export /g,'');
 const context=vm.createContext({pool,fetch:fetchImpl,process:{env:{FEC_API_KEY:'fixture'}},URL,console});
 return vm.runInContext(source+'\n({importConsultantsFromFec})',context);
}
test('unsafe import blocks before database/provider calls, including truthy nonboolean dryRun',async()=>{
 let calls=0;const service=await importer({query:async()=>{calls++;throw Error('must not connect');}},async()=>{calls++;throw Error('must not request');});
 for(const options of [{},{dryRun:false},{dryRun:'true'}])await assert.rejects(service.importConsultantsFromFec(options),{code:'CONSULTANT_TRANSACTION_LEDGER_REQUIRED'});
 assert.equal(calls,0);
});
test('preview performs candidate SELECT and provider reads, no schema or run-record writes',async()=>{
 const calls=[];const service=await importer({query:async sql=>{calls.push(sql);return {rows:[]};}},async()=>{throw Error('no candidates');});
 const result=await service.importConsultantsFromFec({dryRun:true,cycle:2026});assert.equal(result.dry_run,true);
 assert.equal(calls.length,1);assert.match(calls[0],/c.election_year = \$3/);assert.doesNotMatch(calls[0],/election_year IS NULL|INSERT|CREATE|ALTER|UPDATE/);
});
