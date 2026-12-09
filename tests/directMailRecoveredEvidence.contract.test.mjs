import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {getDirectMailDirectory} from '../services/directMailDirectory.service.js';
import {getDirectMailRecoveredEvidence,validateRecoveredEvidence} from '../services/directMailRecoveredEvidence.js';
const stored=JSON.parse(fs.readFileSync(new URL('../data/directMailRecoveredEvidence.json',import.meta.url),'utf8'));
test('directory response attaches the snapshot to Pivot only and leaves all 21 identities separate',()=>{
 const result=getDirectMailDirectory();assert.equal(result.total,21);assert.equal(new Set(result.results.map(r=>r.directory_id)).size,21);
 const published=result.results.filter(r=>r.recovered_fec_evidence);assert.equal(published.length,1);assert.equal(published[0].directory_id,'web:thepivot.com');
 assert.equal(published[0].id,undefined);assert.equal(published[0].influence_score,undefined);assert.equal(published[0].total_fec_disbursements,undefined);
 assert.equal(getDirectMailRecoveredEvidence('web:other.test'),null);
});
test('three exact string sub-IDs and legacy associations survive; shared images do not collapse payments',()=>{
 const e=getDirectMailRecoveredEvidence('web:thepivot.com');assert.equal(e.payments.length,3);assert.equal(new Set(e.payments.map(p=>p.sub_id)).size,3);
 assert.deepEqual(e.payments.map(p=>p.sub_id),['4082420261584659287','4082120261584500993','4082120261584500994']);
 assert.deepEqual(e.payments.map(p=>p.original_consultant_id).sort(),['17303','17333','17356']);
 assert.equal(e.payments[1].recovered_image_number,e.payments[2].recovered_image_number);assert.equal('total_amount'in e,false);
});
test('search and pagination remain compatible and responses cannot mutate stored evidence',()=>{
 const e=getDirectMailDirectory({search:'pivot',state:'DC',category:'Direct Mail'});assert.equal(e.total,1);
 e.results[0].recovered_fec_evidence.payments[0].amount='1';assert.equal(getDirectMailRecoveredEvidence('web:thepivot.com').payments[0].amount,'57642.32');
 assert.equal(getDirectMailDirectory({search:'pivot',state:'UT'}).total,0);
});
test('changed scope, duplicate identifiers and numeric IDs fail validation',()=>{
 const a=structuredClone(stored);a.payments[0].committee_id='C00000001';assert.throws(()=>validateRecoveredEvidence(a),/SCOPE_MISMATCH/);
 const b=structuredClone(stored);b.payments[1].sub_id=b.payments[0].sub_id;assert.throws(()=>validateRecoveredEvidence(b),/REPEATED/);
 const c=structuredClone(stored);c.payments[0].sub_id=123;assert.throws(()=>validateRecoveredEvidence(c),/INVALID_RECOVERED_IDENTIFIER/);
});
test('snapshot retains evidence provenance and pending review labels without database or provider imports',()=>{
 assert.equal(stored.source_hashes.recovery,'7b74f5c0d4f8784439c0229497dd2f41e0b1f22a938b2e5fb09906dbbcf89b97');
 const e=getDirectMailRecoveredEvidence('web:thepivot.com');assert.match(e.identity_status,/not an approved/);assert.match(e.filing_review_status,/not reconciled/);
 const source=fs.readFileSync(new URL('../services/directMailRecoveredEvidence.js',import.meta.url),'utf8');assert.doesNotMatch(source,/pool|fetch\(|axios|dotenv/);
});
