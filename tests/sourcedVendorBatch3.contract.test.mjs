import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {validateSourcedVendorManifest,sourcedVendorImportPlan} from '../services/sourcedVendorImport.js';
// Batch-three assertions retain their original 36-profile scope as later batches are added.
const completeManifest=JSON.parse(fs.readFileSync(new URL('../data/sourcedVendorImport.json',import.meta.url)));
const manifest={...completeManifest,profiles:completeManifest.profiles.slice(0,36)};
test('batch three retains 36 unique sourced company profiles with no guessed payee identity',()=>{assert.equal(validateSourcedVendorManifest(manifest).profiles.length,36);assert.equal(new Set(manifest.profiles.map(p=>p.external_id)).size,36);});
test('first 29 company profiles are preserved while seven additions are proposed',()=>{const existing=manifest.profiles.slice(0,29).map((p,i)=>({...p,id:i+3,vendor_name:p.name,source:manifest.source}));const plan=sourcedVendorImportPlan(manifest,existing);assert.equal(plan.preserved,29);assert.equal(plan.inserts,7);assert.equal(plan.conflicts,0);});
test('unpublished or protected emails are retained as missing',()=>{for(const name of ['The Lukens Company','Nexus Direct','Middle Seat','Lilly & Company','WilmerHale'])assert.equal(manifest.profiles.find(p=>p.name===name).email,null);assert.equal(manifest.profiles.find(p=>p.name==='Middle Seat').phone,null);});
