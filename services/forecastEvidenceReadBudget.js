function timeoutError(phase){const error=new Error('Forecast evidence read exceeded its database budget.');error.code='FORECAST_EVIDENCE_READ_TIMEOUT';error.phase=phase;return error;}
async function acquire(pool, ms){
 let expired=false;
 return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{expired=true;reject(timeoutError('connection'));},ms);
  Promise.resolve().then(()=>pool.connect()).then(client=>{
   if(expired){try{client.release();}catch{}return;}
   clearTimeout(timer);resolve(client);
  },error=>{clearTimeout(timer);if(!expired)reject(error);});
 });
}
// A dedicated transaction gives this nested read its own deadline without
// changing pool-wide or session-wide timeouts. Failed connections are discarded.
export async function withForecastEvidenceBudget(pool, load, {budgetMs=1400, acquireMs=300}={}) {
 const budget=Math.max(5,Math.min(2000,Number(budgetMs)||1400));
 const deadline=Date.now()+budget;
 const client=await acquire(pool,Math.max(1,Math.min(Number(acquireMs)||300,budget)));
 let released=false,failed=false,tail=Promise.resolve(),timer;
 const release=destroy=>{if(!released){released=true;client.release(destroy);}};
 const remaining=()=>{const ms=deadline-Date.now();if(ms<=0||released)throw timeoutError('query');return ms;};
 const db={query(text,values=[]){
  const pending=tail.then(async()=>{
   if(failed)throw timeoutError('stopped');
   try{
    let ms=remaining();
    await client.query({text:`SET LOCAL statement_timeout = '${ms}ms'`,query_timeout:ms});
    ms=remaining();
    return await client.query({text,values,query_timeout:ms});
   }catch(error){failed=true;throw error;}
  });
  tail=pending.catch(()=>{});return pending;
 }};
 const work=async()=>{
  await client.query({text:'BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY',query_timeout:remaining()});
  await client.query({text:"SET LOCAL lock_timeout = '500ms'",query_timeout:remaining()});
  const result=await load(db);
  await tail;
  await client.query({text:'ROLLBACK',query_timeout:remaining()});
  return result;
 };
 try{
  const expiry=new Promise((_,reject)=>{timer=setTimeout(()=>{failed=true;release(true);reject(timeoutError('query'));},Math.max(1,deadline-Date.now()));});
  const result=await Promise.race([work(),expiry]);release(false);return result;
 }catch(error){release(true);throw error;}
 finally{clearTimeout(timer);}
}
