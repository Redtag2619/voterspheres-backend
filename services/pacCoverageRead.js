import {classifyPacIssue} from './pacCoverageStatus.js';
export const PAC_COVERAGE_SCOPE='Positive non-memo itemized other-political-committee receipts with contributor committee IDs, to linked authorized House/Senate committees, F3 line 11C; excludes independent expenditures. Not filing-completeness certification or amendment reconciliation.';
export async function applyPacCoverage(pool,rows,cycle){
 let publications=[];let available=true;
 try{
  const exists=await pool.query("SELECT to_regclass('public.pac_coverage_version') AS name");
  if(!exists.rows[0]?.name)available=false;
  else if(!(await pool.query('SELECT version FROM pac_coverage_version WHERE version=1')).rows.length)available=false;
  else publications=(await pool.query(`SELECT j.candidate_id,j.phase,j.pages,j.last_error,j.next_due_at,j.updated_at,p.receipts,p.cutoff::text,p.published_at FROM pac_coverage_jobs j LEFT JOIN pac_coverage_publications p ON p.scan_id=j.published_scan_id AND p.candidate_id=j.candidate_id AND p.cycle=j.cycle WHERE j.cycle=$1 AND j.candidate_id=ANY($2::text[])`,[cycle,rows.map(row=>row.candidate_id)])).rows;
 }catch{available=false;}
 const lookup=new Map(publications.map(row=>[row.candidate_id,row]));
 return rows.map(row=>{
  const evidence=lookup.get(row.candidate_id);const published=Boolean(evidence?.published_at);
  const legacy=Array.isArray(row.pac_contributions)?row.pac_contributions:[];
  const supported=/^[HS][A-Z0-9]{8}$/.test(row.candidate_id||'');
  const status=!available?'unavailable':!supported?'outside_scope':evidence?.last_error?classifyPacIssue(evidence.last_error).status:evidence?.phase==='finished'&&published?'scoped_scan_finished':evidence?(Number(evidence.pages||0)>0?'in_progress':'queued'):legacy.length?'legacy_limited':'not_checked';
  const pacs=published?evidence.receipts:legacy;
  return {...row,pac_contributions:pacs,pac_coverage:{status,last_error:evidence?.last_error||null,next_due_at:evidence?.next_due_at||null,scope:PAC_COVERAGE_SCOPE,published_at:evidence?.published_at||null,cutoff:evidence?.cutoff||null,has_publication:published,has_named_evidence:pacs.length>0,stale:published?Date.now()-new Date(evidence.published_at).getTime()>7*86400000:null,refresh_in_progress:published&&evidence.phase!=='finished'&&!evidence.last_error},
   funding_sources:(row.funding_sources||[]).filter(source=>source.source!=='PAC Contributions'),
   pac_coverage_search_note:'PAC-name search is limited to at most 5,000 filtered fundraising candidates; it is not a nationwide PAC search.'};
 });
}
