import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {validateSourcedVendorManifest,sourcedVendorImportPlan} from '../services/sourcedVendorImport.js';
// Keep batch-two assertions scoped to the original 29 profiles as the catalog grows.
const completeManifest=JSON.parse(fs.readFileSync(new URL('../data/sourcedVendorImport.json',import.meta.url)));
const manifest={...completeManifest,profiles:completeManifest.profiles.slice(0,29)};
test('29 sourced profiles retain unique domains, exact sources and unlinked FEC identities',()=>{assert.equal(validateSourcedVendorManifest(manifest).profiles.length,29);assert.equal(new Set(manifest.profiles.map(p=>p.external_id)).size,29);});
test('original 22 profiles are preserved and next seven are proposed without consultant or payee writes',()=>{const old=manifest.profiles.slice(0,22).map((p,i)=>({...p,id:i+3,vendor_name:p.name,source:manifest.source}));const plan=sourcedVendorImportPlan(manifest,old);assert.equal(plan.preserved,22);assert.equal(plan.inserts,7);assert.equal(plan.conflicts,0);});
test('purpose restricted or unreadable emails do not become general contact guesses',()=>{for(const name of ['Targeted Victory','Blue State','Numero'])assert.equal(manifest.profiles.find(p=>p.name===name).email,null);});
