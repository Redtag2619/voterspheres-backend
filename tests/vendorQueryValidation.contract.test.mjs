import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {vendorSpendReadSql} from '../services/vendorSpendRead.js';
test('invalid mode fails closed; explicit legacy mode retains query text',()=>{assert.throws(()=>vendorSpendReadSql('SELECT 1','invalid'),{code:'INVALID_VENDOR_READ_MODE'});assert.equal(vendorSpendReadSql('SELECT 1','legacy'),'SELECT 1');});
test('validation rejects mutation flags before loading credentials or opening database',()=>{const script=fileURLToPath(new URL('../scripts/validateVendorSpendQuery.mjs',import.meta.url));const r=spawnSync(process.execPath,[script,'--apply'],{encoding:'utf8',env:{...process.env,DATABASE_URL:'postgresql://invalid.invalid/unreachable'}});assert.notEqual(r.status,0);assert.match(r.stderr,/Only --cycle/);assert(!r.stdout.includes('dotenv'));});
