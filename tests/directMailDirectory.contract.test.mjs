import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {getDirectMailDirectory} from '../services/directMailDirectory.service.js';
test('catalog has 21 unique sourced public profiles without invented FEC identities or scores',()=>{
 const data=getDirectMailDirectory();assert.equal(data.total,21);assert.equal(new Set(data.results.map(row=>row.directory_id)).size,21);
 for(const row of data.results){assert.equal(row.category,'Direct Mail');assert.equal(new URL(row.website).protocol,'https:');assert.equal(row.contact_delivery_verified,false);assert.equal(row.fec_relationship_status,'Not assessed');assert.ok(row.sources.length);assert.equal(row.id,undefined);assert.equal(row.influence_score,undefined);assert.equal(row.total_fec_disbursements,undefined);}
 assert.ok(data.results.some(row=>row.name==='The Pivot Group'));assert.ok(!data.results.some(row=>row.name==='Winning Mark'));
});
test('search, state and category intersect; absent matches remain empty',()=>{
 assert.equal(getDirectMailDirectory({search:'  PIVOT  group '}).results[0].name,'The Pivot Group');
 assert.equal(getDirectMailDirectory({search:'pivot',state:'DC',category:'Direct Mail'}).total,1);
 assert.equal(getDirectMailDirectory({search:'pivot',state:'UT'}).total,0);
 assert.equal(getDirectMailDirectory({search:'no such firm'}).total,0);
});
test('pagination is explicit and invalid budgets fail; returned data cannot mutate catalog',()=>{
 const one=getDirectMailDirectory({page:1,limit:5}),two=getDirectMailDirectory({page:2,limit:5});assert.equal(one.total,21);assert.equal(one.results.length,5);assert.notEqual(one.results[0].directory_id,two.results[0].directory_id);
 one.results[0].name='mutated';assert.notEqual(getDirectMailDirectory({limit:5}).results[0].name,'mutated');
 for(const input of [{page:0},{page:1.5},{limit:101},{limit:-1},{search:'x'.repeat(201)}])assert.throws(()=>getDirectMailDirectory(input),{code:'INVALID_DIRECTORY_QUERY'});
});
test('actual catalog route returns sourced results without any pool or seed calls',()=>{
 const handlers=new Map();let calls=0,body,status=200;
 const source=fs.readFileSync(new URL('../routes/consultants.routes.js',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace('export default router;','');
 const context=vm.createContext({express:{Router:()=>({get:(url,fn)=>handlers.set(url,fn)})},pool:{query(){calls++;throw Error('no database allowed');}},getDirectMailDirectory});
 vm.runInContext(source,context);const handler=handlers.get('/direct-mail-directory');assert.ok(handler);
 const res={json(value){body=value;return this;},status(value){status=value;return this;}};
 handler({query:{search:'pivot'}},res);assert.equal(status,200);assert.equal(body.total,1);assert.equal(calls,0);
 handler({query:{limit:'999'}},res);assert.equal(status,400);assert.equal(calls,0);
});
