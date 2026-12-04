import {previewSupersession,supersessionSnapshot,acknowledgmentSchema,oldScan} from '../services/moneyFailureSupersession.js';
const args=process.argv.slice(2);if(args.some(a=>a!=='--apply'&&!/^--plan=[a-f0-9]{64}$/.test(a)))throw new Error('Use preview without flags or --apply --plan=<preview hash>');
const apply=args.includes('--apply'),plan=args.find(a=>a.startsWith('--plan='))?.slice(7);
if(apply&&!plan)throw new Error('Apply requires reviewed preview plan');
const {pool}=await import('../db/pool.js');
const {withMoneyImportLock}=await import('../services/moneyImportIntegrity.js');
async function work(client){await client.query(apply?'BEGIN':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');try{
 await client.query("SET LOCAL statement_timeout='15s'");await client.query("SET LOCAL lock_timeout='3s'");
 const preview=previewSupersession(await supersessionSnapshot(client));
 if(apply){
  if(plan!==preview.plan)throw Object.assign(new Error(),{code:'PREVIEW_CHANGED'});
  await client.query(acknowledgmentSchema);
  const existing=await client.query('SELECT plan FROM public.money_failure_supersessions WHERE old_scan_id=$1',[oldScan]);
  if(existing.rows.length&&existing.rows[0].plan!==plan)throw Object.assign(new Error(),{code:'ACKNOWLEDGMENT_ALREADY_EXISTS'});
  if(!existing.rows.length)await client.query('INSERT INTO public.money_failure_supersessions(old_scan_id,reason,plan,evidence) VALUES($1,$2,$3,$4::jsonb)',[oldScan,'Combined donor failure superseded by completed individual committee publications',plan,JSON.stringify(preview.evidence)]);
  await client.query('COMMIT');
 }else await client.query('ROLLBACK');
 console.log(JSON.stringify({ok:true,mode:apply?'acknowledged':'preview',...preview,policy:'Original scan, error, cursor, staged records, holds and publication pointers preserved. Apply writes only acknowledgment storage.'},null,2));
}catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}}
try{if(apply)await withMoneyImportLock(pool,work);else{const c=await pool.connect();try{await work(c);}finally{c.release();}}}catch(e){console.error(JSON.stringify({ok:false,code:e.code||'SUPERSESSION_FAILED'}));process.exitCode=1;}finally{await pool.end();}
