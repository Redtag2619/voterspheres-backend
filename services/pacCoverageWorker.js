import crypto from 'node:crypto';
import {createFecHttpClient} from './fecHttpClient.js';
import {PAC_SCOPE,fail,committeeUrl,committeePage,receiptUrl,receiptPage,parseFecMoneyJson} from './pacCoverageProtocol.js';
export async function transaction(client,work){await client.query('BEGIN');try{const result=await work();await client.query('COMMIT');return result;}catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}}
export async function requirePacStorage(client){const marker=await client.query("SELECT to_regclass('public.pac_coverage_version') AS name");if(!marker.rows[0]?.name)throw fail('PAC_STORAGE_REQUIRED');if(!(await client.query('SELECT version FROM pac_coverage_version WHERE version=1')).rows.length)throw fail('PAC_STORAGE_VERSION_MISMATCH');}
export async function commitStep(client,job,step){return transaction(client,async()=>{
 const locked=await client.query('SELECT scan_id,pages FROM pac_coverage_jobs WHERE candidate_id=$1 AND cycle=$2 FOR UPDATE',[job.candidate_id,job.cycle]);
 if(String(locked.rows[0]?.scan_id)!==String(job.scan_id)||Number(locked.rows[0]?.pages)!==Number(job.pages))throw fail('PAC_CHECKPOINT_MOVED');
 for(const record of step.records||[]){
  const previous=await client.query('SELECT digest FROM pac_coverage_records WHERE scan_id=$1 AND record_id=$2',[job.scan_id,record.id]);
  if(previous.rows.length&&previous.rows[0].digest!==record.digest)throw fail('PAC_RECORD_CHANGED_DURING_SCAN');
  await client.query(`INSERT INTO pac_coverage_records(scan_id,record_id,committee_id,contributor_id,contributor_name,amount,digest,payload) VALUES($1,$2,$3,$4,$5,$6::numeric,$7,$8::jsonb) ON CONFLICT(scan_id,record_id) DO NOTHING`,[job.scan_id,record.id,record.committee,record.contributor,record.name,record.amount,record.digest,JSON.stringify(record.payload)]);
 }
 await client.query(`UPDATE pac_coverage_jobs SET phase=$3,state=$4::jsonb,pages=pages+1,last_error=NULL,updated_at=now(),next_due_at=NULL WHERE candidate_id=$1 AND cycle=$2`,[job.candidate_id,job.cycle,step.phase,JSON.stringify(step.state)]);
});}
export async function publish(client,job){return transaction(client,async()=>{
 const lock=await client.query('SELECT scan_id,phase,pages FROM pac_coverage_jobs WHERE candidate_id=$1 AND cycle=$2 FOR UPDATE',[job.candidate_id,job.cycle]);
 if(String(lock.rows[0]?.scan_id)!==String(job.scan_id)||lock.rows[0]?.phase!=='receipts'||Number(lock.rows[0]?.pages)!==Number(job.pages)||(job.state.committeeIndex||0)<job.state.committees.length)throw fail('PAC_NOT_READY_TO_PUBLISH');
 const totals=await client.query(`SELECT contributor_id AS committee_id,MAX(contributor_name) AS committee_name,SUM(amount)::text AS amount,COUNT(*)::text AS transactions FROM pac_coverage_records WHERE scan_id=$1 GROUP BY contributor_id ORDER BY SUM(amount) DESC,contributor_id`,[job.scan_id]);
 await client.query(`INSERT INTO pac_coverage_publications(scan_id,candidate_id,cycle,cutoff,receipts) VALUES($1,$2,$3,$4,$5::jsonb)`,[job.scan_id,job.candidate_id,job.cycle,job.cutoff,JSON.stringify(totals.rows)]);
 await client.query(`UPDATE pac_coverage_jobs SET phase='finished',published_scan_id=scan_id,published_at=now(),next_due_at=now()+interval '7 days',last_error=NULL,updated_at=now() WHERE candidate_id=$1 AND cycle=$2`,[job.candidate_id,job.cycle]);
});}
export async function restartJob(client,job){return transaction(client,async()=>{
 await client.query(`INSERT INTO pac_coverage_scan_history(scan_id,candidate_id,cycle,snapshot) SELECT scan_id,candidate_id,cycle,to_jsonb(j) FROM pac_coverage_jobs j WHERE candidate_id=$1 AND cycle=$2 ON CONFLICT(scan_id) DO NOTHING`,[job.candidate_id,job.cycle]);
 await client.query(`UPDATE pac_coverage_jobs SET scan_id=$3,phase='committees',state='{}'::jsonb,cutoff=CURRENT_DATE,pages=0,next_due_at=CASE WHEN last_error='FEC_RATE_LIMIT' THEN next_due_at ELSE NULL END,last_error=NULL,updated_at=now() WHERE candidate_id=$1 AND cycle=$2`,[job.candidate_id,job.cycle,crypto.randomUUID()]);
});}
export async function runPacCoverage(pool,options,{fetchImpl=globalThis.fetch,createClient=createFecHttpClient,onProgress=()=>{}}={}){
 const client=await pool.connect();let locked=false,requests=0,pages=0,published=0,budgetDenied=false,retryAt=null;const errors=[],excluded=[],verified=new Set();
 try{
  locked=(await client.query("SELECT pg_try_advisory_lock(hashtextextended('voterspheres:pac-coverage:v1',0)) AS acquired")).rows[0]?.acquired===true;
  if(!locked)throw fail('PAC_IMPORT_LOCK_BUSY');await requirePacStorage(client);
  const key=process.env.FEC_API_KEY||process.env.OPENFEC_API_KEY;if(!key)throw fail('FEC_KEY_MISSING');
  const registered=await client.query('SELECT cycle_year FROM election_cycles WHERE is_selectable=true AND cycle_year=ANY($1::int[])',[options.cycles]);if(options.cycles.some(c=>!registered.rows.some(r=>Number(r.cycle_year)===c)))throw fail('PAC_CYCLE_NOT_SELECTABLE');
  // Source identity is candidate+cycle, never a numeric candidate row ID or a cross-year copy.
  await client.query(`INSERT INTO pac_coverage_jobs(candidate_id,cycle,scan_id,cutoff)
    SELECT id,cycle,gen_random_uuid(),CURRENT_DATE FROM (
      SELECT fec_candidate_id AS id,election_year AS cycle FROM candidates
      UNION SELECT candidate_id AS id,election_year AS cycle FROM fundraising_live
    ) q WHERE id ~ '^[HS][A-Z0-9]{8}$' AND cycle=ANY($1::int[]) AND (cardinality($2::text[])=0 OR id=ANY($2::text[]))
    ON CONFLICT(candidate_id,cycle) DO NOTHING`,[options.cycles,options.ids]);
  if(options.restart){const existing=await client.query('SELECT * FROM pac_coverage_jobs WHERE cycle=ANY($1::int[]) AND candidate_id=ANY($2::text[])',[options.cycles,options.ids]);for(const job of existing.rows)await restartJob(client,job);}
  const request=createClient({fetchImpl:async(...args)=>{if(requests>=options.requests){budgetDenied=true;throw fail('PAC_REQUEST_BUDGET');}requests++;const response=await fetchImpl(...args);const header=response.headers?.get('retry-after');if(header){const seconds=Number(header);const time=String(header).trim()!==''&&Number.isFinite(seconds)?Date.now()+seconds*1000:Date.parse(header);if(Number.isFinite(time))retryAt=Math.max(retryAt||0,time);}return response;},decodeResponse:async response=>parseFecMoneyJson(await response.text())});
  while(pages<options.pages&&requests<options.requests){
   const found=await client.query(`SELECT *,cutoff::text AS cutoff FROM pac_coverage_jobs
      WHERE cycle=ANY($1::int[]) AND (cardinality($2::text[])=0 OR candidate_id=ANY($2::text[]))
      AND NOT(candidate_id||':'||cycle::text=ANY($3::text[])) AND (next_due_at IS NULL OR next_due_at<=now())
      ORDER BY (phase<>'finished' AND pages>0) DESC,updated_at,candidate_id,cycle LIMIT 1`,[options.cycles,options.ids,excluded]);
   let job=found.rows[0];if(!job)break;
   if(job.phase==='finished'){
    await restartJob(client,job);continue;
   }
   retryAt=null;
   try{
    if(job.phase==='committees'){
     const current=Number(job.state.page||1);
     if(current>1&&!verified.has(job.scan_id)){
      const first=committeePage(job,await request(committeeUrl(job,key,1)));if(first.fingerprint!==job.state.anchor)throw fail('PAC_COMMITTEE_ANCHOR_CHANGED');verified.add(job.scan_id);
      if(requests>=options.requests)break;
     }
     const result=committeePage(job,await request(committeeUrl(job,key,current)));
     if(current>1&&(!result.pages||!result.received)&&current<=result.pages)throw fail('PAC_COMMITTEE_PAGE_REQUIRES_REVIEW');
     const all=[...new Set([...(job.state.committees||[]),...result.committees])].sort();
     const fingerprints=job.state.fingerprints||[];if(fingerprints.includes(result.fingerprint)&&result.pages>0)throw fail('PAC_REPEATED_COMMITTEE_PAGE');
     const complete=current>=result.pages;
     // No linked authorized committees is unknown, not zero PAC contributions.
     if(complete&&!all.length)throw fail('PAC_NO_LINKED_AUTHORIZED_COMMITTEES');
     await commitStep(client,job,{phase:complete?'receipts':'committees',state:{committees:all,committeeIndex:0,cursor:{},page:current+1,anchor:job.state.anchor||result.fingerprint,fingerprints:[...fingerprints,result.fingerprint]}});pages++;onProgress({candidate_id:job.candidate_id,cycle:job.cycle,pages_committed:pages,provider_requests:requests});
    }else{
     if((job.state.committeeIndex||0)>=job.state.committees.length){await publish(client,job);published++;continue;}
     const result=receiptPage(job,await request(receiptUrl(job,key)));
     const fingerprints=job.state.receiptFingerprints||[];if(!result.complete&&fingerprints.includes(result.fingerprint))throw fail('PAC_REPEATED_RECEIPT_PAGE');
     const state={...job.state,cursor:result.complete?{}:result.cursor,committeeIndex:(job.state.committeeIndex||0)+(result.complete?1:0),receiptFingerprints:result.complete?[]:[...fingerprints,result.fingerprint]};
     await commitStep(client,job,{phase:'receipts',state,records:result.records});pages++;onProgress({candidate_id:job.candidate_id,cycle:job.cycle,pages_committed:pages,provider_requests:requests});
    }
   }catch(error){if(budgetDenied)break;
    const code=String(error.code||'PAC_IMPORT_FAILED');errors.push({candidate_id:job.candidate_id,cycle:job.cycle,code,provider_status:error.providerStatus||null});excluded.push(job.candidate_id+':'+job.cycle);
    await client.query(`UPDATE pac_coverage_jobs SET last_error=$3,next_due_at=$4::timestamptz,updated_at=now() WHERE candidate_id=$1 AND cycle=$2`,[job.candidate_id,job.cycle,code,new Date(Math.max(Date.now()+3600000,retryAt||0)).toISOString()]);
   }
  }
  return {ok:errors.length===0,pages_committed:pages,provider_requests:requests,published,errors,budget_exhausted:pages>=options.pages||requests>=options.requests,scope:PAC_SCOPE,policy:'Paused progress is not complete coverage. Prior publications remain visible. No AI tokens used.'};
 }finally{try{if(locked)await client.query("SELECT pg_advisory_unlock(hashtextextended('voterspheres:pac-coverage:v1',0))");}finally{client.release();}}
}
