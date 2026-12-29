import {checkHeldProviderDeferral} from '../services/moneyProviderFailureDeferralCR12.js';
import {acknowledgedMoneyFailure} from '../services/moneyFailureSupersession.js';
import 'dotenv/config';
import {pool} from '../db/pool.js';
import {heldScopeWarning} from '../services/moneyScopeHold.js';
import {moneyRefreshIntervals,moneyRefreshDecision} from '../services/moneyStoragePolicy.js';
const client=await pool.connect();
try{
 await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 await client.query("SET LOCAL TIME ZONE 'UTC'");
 const r=await client.query(`SELECT c.lane,c.cycle,c.scope_key,c.published_at,c.needs_scores,
 s.status,s.pages,s.records,s.last_error,s.updated_at,s.completed_at,s.cutoff::text,p.cutoff::text AS published_cutoff,
 h.held_at,h.reason AS hold_reason
 FROM money_import_checkpoints c LEFT JOIN money_import_scans s ON s.id=c.active_scan_id
 LEFT JOIN money_import_scans p ON p.id=c.published_scan_id
 LEFT JOIN money_import_scope_holds h ON h.lane=c.lane AND h.cycle=c.cycle AND h.scope_key=c.scope_key
 ORDER BY c.cycle,c.lane,c.scope_key`);
 const alerts=[],warnings=[],deferred_provider_failures=[],intervals=moneyRefreshIntervals();
 for(const row of r.rows){
  const label=`${row.lane}/${row.cycle}/${row.scope_key}`;
  const decision=moneyRefreshDecision({status:row.status,completedAt:row.completed_at,updatedAt:row.updated_at},row.lane,intervals);
  row.next_due_at=decision.nextDueAt||null;
  const holdWarning=heldScopeWarning(row);
  if(holdWarning){
    row.next_due_at=null;
    warnings.push(holdWarning);
    if(row.last_error){
      if(await acknowledgedMoneyFailure(client,row))warnings.push(`${label}: historical failure acknowledged as superseded; original error preserved`);
      else if(row.lane==='vendors'&&row.cycle===2026&&row.scope_key==='national'&&row.last_error==='FEC_REQUEST_FAILED'){
        const deferral=await checkHeldProviderDeferral(client,row);
        deferred_provider_failures.push({lane:row.lane,cycle:row.cycle,scope_key:row.scope_key,original_error:row.last_error,
          status:deferral.status,expires_at:deferral.expires_at??null,unresolved:true,coverage_complete:false});
        if(deferral.active)warnings.push(`${label}: expressly deferred unresolved provider failure until ${deferral.expires_at}; original error and incomplete national coverage preserved; no automatic resume or renewal`);
        else alerts.push(`${label}: ${row.last_error} (deferral ${deferral.status})`);
      }
      else if(row.last_error)alerts.push(`${label}: ${row.last_error}`);
    }
    if(row.needs_scores)warnings.push(`${label}: score rebuild pending`);
    continue;
  }
  if(row.last_error)alerts.push(`${label}: ${row.last_error}`);
  if(row.needs_scores)warnings.push(`${label}: score rebuild pending`);
  if(row.status==='not_available_yet')warnings.push(`${label}: FEC transaction period not available yet; next run will recheck`);
  else if(!row.published_at)warnings.push(`${label}: no completed publication yet`);
  if(['paused','publishing'].includes(row.status)&&Date.now()-new Date(row.updated_at).getTime()>48*3600000)alerts.push(`${label}: progress older than 48 hours`);
  if(row.published_at&&Date.now()-new Date(row.published_at).getTime()>7*86400000)warnings.push(`${label}: published data older than seven days`);
 }
 if(!r.rows.length)warnings.push('No resumable imports have been configured or run.');
 console.log(JSON.stringify({checked_at:new Date().toISOString(),alerts,warnings,deferred_provider_failures,scopes:r.rows,policy:'Read-only job progress, not certification of provider filing completeness.'},null,2));
 if(alerts.length)process.exitCode=1;
}catch(error){console.error(JSON.stringify({ok:false,code:error.code||'MONITOR_FAILED'}));process.exitCode=1;}
finally{await client.query('ROLLBACK');client.release();await pool.end();}
