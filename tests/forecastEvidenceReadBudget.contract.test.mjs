import test from 'node:test';import assert from 'node:assert/strict';
import {withForecastEvidenceBudget} from '../services/forecastEvidenceReadBudget.js';
test('forecast source read uses its own repeatable read-only transaction and releases the client',async()=>{
 const sql=[],releases=[];const client={async query(q){sql.push(q.text);return {rows:[]};},release(v){releases.push(v);}};
 const result=await withForecastEvidenceBudget({connect:async()=>client},async db=>{await db.query('SELECT 1');return 3;});
 assert.equal(result,3);assert.match(sql[0],/REPEATABLE READ, READ ONLY/);assert.equal(sql.at(-1),'ROLLBACK');assert.deepEqual(releases,[false]);
});
test('hung source query is bounded and connection is discarded only once',async()=>{
 const releases=[];const client={query(q){return q.text==='SELECT hung'?new Promise(()=>{}):Promise.resolve({rows:[]});},release(v){releases.push(v);}};
 await assert.rejects(withForecastEvidenceBudget({connect:async()=>client},db=>db.query('SELECT hung'),{budgetMs:15,acquireMs:5}),e=>e.code==='FORECAST_EVIDENCE_READ_TIMEOUT');assert.deepEqual(releases,[true]);
});
test('late pool acquisition releases the unused client without sending SQL',async()=>{
 let resolve;const releases=[],queries=[];const connection=new Promise(r=>{resolve=r;});
 await assert.rejects(withForecastEvidenceBudget({connect:()=>connection},()=>{}, {budgetMs:30,acquireMs:5}));
 resolve({query:q=>queries.push(q),release:v=>releases.push(v)});await new Promise(r=>setTimeout(r,1));
 assert.equal(queries.length,0);assert.equal(releases.length,1);
});
test('database error is propagated and a failed transaction is discarded',async()=>{
 const releases=[];const client={async query(q){if(q.text==='SELECT broken')throw Object.assign(Error('read failed'),{code:'57014'});return {rows:[]};},release(v){releases.push(v);}};
 await assert.rejects(withForecastEvidenceBudget({connect:async()=>client},db=>db.query('SELECT broken')),e=>e.code==='57014');assert.deepEqual(releases,[true]);
});
