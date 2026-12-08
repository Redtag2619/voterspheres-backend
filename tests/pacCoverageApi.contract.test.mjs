import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {applyPacCoverage} from '../services/pacCoverageRead.js';
test('actual fundraising reader carries published scope and filters newly collected committee names',async()=>{
 const s=fs.readFileSync(new URL('../services/intelligence.service.js',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/export /g,'');
 const statements=[];
 const rows=[{candidate_id:'H6VA00123',name:'Example',receipts:'100',cash_on_hand:'25',election_year:2028,source_payload:{} }];
 const pool={query:async(sql,values)=>{
  statements.push({sql,values});if(sql.includes('to_regclass'))return {rows:[{name:'pac_coverage_version'}]};if(sql.includes('SELECT version'))return {rows:[{version:1}]};
  if(sql.includes('FROM pac_coverage_jobs'))return {rows:[{candidate_id:'H6VA00123',phase:'finished',receipts:[{committee_id:'C00123456',committee_name:'Newly Collected Committee',amount:'12.25'}],cutoff:'2028-01-01',published_at:new Date().toISOString()}]};
  throw Error('Unexpected coverage fixture query');
 }};
 const context=vm.createContext({pool,applyPacCoverage,Date,Map,Set,process:{env:{}},console:{error(){},warn(){}},normalizeFederalElectionCycle:value=>Number(value),dashboardReadQuery:async(sql,values)=>{statements.push({sql,values});return {rows};},withDashboardReads:fn=>fn,donorReadRequest(){}});
 vm.runInContext(s+'\nthis.read=getFundraisingLeaderboard;',context);
 const response=await context.read({cycle:2028,pac:'Newly Collected',limit:10});assert.equal(response.ok,true);assert.equal(response.leaderboard.length,1);assert.equal(response.leaderboard[0].receipts,100);assert.equal(response.leaderboard[0].pac_contributions[0].amount,'12.25');assert.equal(response.leaderboard[0].pac_coverage.status,'scoped_scan_finished');
 assert.deepEqual(statements.find(call=>call.sql.includes('FROM pac_coverage_jobs')).values,[2028,['H6VA00123']]);
 assert.doesNotMatch(s,/Math\.round\(receipts \* 0\.(16|52|21|07)\)/);
});
test('finance insight qualifies observed share and retains per-candidate coverage',()=>{
 const s=fs.readFileSync(new URL('../services/campaignFinanceIntelligence.service.js',import.meta.url),'utf8');assert.match(s,/\.\.\.row/);assert.match(s,/observed committee share \(partial\)/);assert.match(s,/Coverage is partial and scope-limited/);
});
