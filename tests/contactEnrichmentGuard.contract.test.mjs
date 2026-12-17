import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
const original=fs.readFileSync(new URL('../services/consultantContactEnrichment.service.js',import.meta.url),'utf8');
let calls=0;globalThis.__contactGuardPool={query:()=>{calls++;throw Error('Unexpected database access');}};
const source=original.replace(/import pool from [^;]+;/,"const pool=globalThis.__contactGuardPool;");
const module=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
test('single-record legacy enrichment rejects before any database or schema access',async()=>{
 await assert.rejects(module.enrichConsultantContact(1,{},{}),error=>error.code==='CONTACT_SOURCE_REVIEW_REQUIRED'&&error.statusCode===409);assert.equal(calls,0);
});
test('batch write and preview cannot fabricate or relabel contact records',async()=>{
 for(const dryRun of [false,true,'true'])await assert.rejects(module.enrichConsultantContactsBatch({dryRun}),error=>error.code==='CONTACT_SOURCE_REVIEW_REQUIRED');assert.equal(calls,0);
});
test('domain/email guessing functions are removed; read/status exports remain available',()=>{
 assert.doesNotMatch(original,/inferWebsiteFromName|inferEmailFromWebsite/);
 assert.equal(typeof module.getConsultantContactEnrichmentStatus,'function');assert.equal(typeof module.getConsultantsNeedingContactEnrichment,'function');
});
