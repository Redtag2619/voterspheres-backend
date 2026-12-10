export const REPORT_GENERATOR_VERSION='typed_reports_v1';
export const REPORT_TYPES={daily_brief:'Daily Intelligence Brief',executive_summary:'Executive Summary',state_report:'State Intelligence Report',donor_report:'Donor & Fundraising Report',opposition_watch:'Opposition Watch Report',rapid_response:'Rapid Response Brief'};
const STATES=new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY AS GU MP PR VI'.split(' '));
const bad=message=>Object.assign(new Error(message),{statusCode:400,code:'INVALID_REPORT_REQUEST'});
export const cleanReportText=value=>String(value??'').replace(/<[^>]*>/g,'').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim();
export function validateReportRequest(payload={}){
 if(!payload||typeof payload!=='object'||Array.isArray(payload))throw bad('Invalid report request.');
 const report_type=payload.report_type??'daily_brief';if(typeof report_type!=='string'||!Object.hasOwn(REPORT_TYPES,report_type))throw bad('Choose a supported report type.');
 if(payload.state!=null&&typeof payload.state!=='string')throw bad('State must be a two-letter code.');
 const state=String(payload.state??'').trim().toUpperCase();if(state&&!STATES.has(state))throw bad('Choose a valid state or territory code.');
 if(report_type==='state_report'&&!state)throw bad('A state is required for a State Intelligence Report.');
 if(payload.title!=null&&(typeof payload.title!=='string'||payload.title.length>200))throw bad('Report title must be at most 200 characters.');
 const raw=payload.workspace_id;let workspace_id=null;if(raw!==undefined&&raw!==null&&raw!==''){if(!/^\d+$/.test(String(raw))||!Number.isSafeInteger(Number(raw))||Number(raw)<1)throw bad('Invalid workspace id.');workspace_id=Number(raw);}
 return {report_type,state:state||null,workspace_id,title:cleanReportText(payload.title)||`${state?state+' ':''}${REPORT_TYPES[report_type]}`};
}
const arr=x=>Array.isArray(x)?x.filter(r=>r&&typeof r==='object'&&!Array.isArray(r)):[];
const rowText=r=>['title','type','signal_type','category','description','summary','purpose','activity_type','contact_type','tags','topic','source'].map(k=>typeof r[k]==='string'?r[k]:Array.isArray(r[k])?r[k].join(' '):'').join(' ');
const fundraising=r=>/\b(donor|donors|fundrais\w*|donation\w*|contribution\w*|pledge\w*|solicitation\w*)\b/i.test(rowText(r));
const opposition=r=>/\b(opposition|opponent\w*|attack\w*|negative ad\w*|contrast|cross.party)\b/i.test(rowText(r));
const response=r=>/\b(rapid response|response|crisis|rebuttal|incident|escalat\w*)\b/i.test(rowText(r));
const urgent=r=>/^(critical|high|urgent|severe|elevated)$/i.test(String(r.priority||r.risk||r.severity||r.threat_level||'').trim());
export function scopeReportRows(rows,{state,workspace_id},kind,firmId){
 return arr(rows).filter(r=>{
  if(r.firm_id!==undefined&&r.firm_id!==null&&String(r.firm_id)!==String(firmId))return false;
  if(state){const declared=r.state??r.state_code??r.candidate_state;if(typeof declared!=='string'||declared.trim().toUpperCase()!==state)return false;}
  if(workspace_id){const id=kind==='workspace_health'?r.workspace_id??r.id:r.workspace_id;if(String(id??'')!==String(workspace_id))return false;}
  return true;
 });
}
const PLANS={
 daily_brief:{focus:'Daily execution priorities from the current operational snapshot.',blocks:[['tasks','Execution priorities'],['signals','Priority signal watch'],['crm_followups','Open stakeholder follow-ups'],['rapid_responses','Response queue']]},
 executive_summary:{focus:'Cross-system decision priorities, workspace health and delivery constraints.',blocks:[['workspace_health','Workspace decision overview'],['vendor_gaps','Vendor delivery constraints'],['recommended_actions','Executive decision requests']]},
 state_report:{focus:'Operational evidence explicitly tagged to the selected state.',blocks:[['signals','State political signals'],['tasks','State execution tasks'],['workspace_health','State workspace health'],['vendor_gaps','State vendor gaps'],['crm_followups','State follow-ups']]},
 donor_report:{focus:'Fundraising-related operational evidence only; this source does not supply a reconciled donor ledger.',blocks:[['crm_followups','Fundraising follow-up pipeline'],['tasks','Fundraising execution tasks'],['signals','Fundraising-related signals'],['recommended_actions','Fundraising review actions']]},
 opposition_watch:{focus:'Explicitly opposition-tagged source records for review, not verified conflicts or inferred political affiliations.',blocks:[['signals','Opposition-tagged signals'],['rapid_responses','Opposition response records'],['tasks','Opposition review tasks'],['recommended_actions','Opposition evidence review actions']]},
 rapid_response:{focus:'Stored response cases, urgent signals and response-specific tasks. No incident facts or approved talking points are invented.',blocks:[['rapid_responses','Active response cases'],['signals','Urgent signal triage'],['tasks','Response ownership tasks'],['recommended_actions','Response review actions']]}
};
export function buildTypedIntelligenceReport({request,mission={},firmId,generatedAt=new Date().toISOString()}){
 const plan=PLANS[request.report_type];if(!plan)throw bad('Unsupported report type.');
 const keys=['mission_items','critical_signals','open_tasks','crm_followups','workspace_health','rapid_responses','vendor_gaps','ai_recommendations'];
 const scoped=Object.fromEntries(keys.map(k=>[k,scopeReportRows(mission[k],request,k,firmId)]));
 const selected={tasks:scoped.open_tasks,signals:scoped.critical_signals,crm_followups:scoped.crm_followups,workspace_health:scoped.workspace_health,rapid_responses:scoped.rapid_responses,vendor_gaps:scoped.vendor_gaps,recommended_actions:scoped.ai_recommendations};
 if(request.report_type==='donor_report')for(const k of Object.keys(selected))selected[k]=selected[k].filter(fundraising);
 if(request.report_type==='opposition_watch')for(const k of Object.keys(selected))selected[k]=selected[k].filter(opposition);
 if(request.report_type==='rapid_response'){
  selected.signals=selected.signals.filter(urgent);selected.tasks=selected.tasks.filter(response);selected.recommended_actions=selected.recommended_actions.filter(response);
 }
 // Only recommendations selected by the plan are carried into the viewer. Derive
 // review actions from matching records when the aggregate recommendation feed lacks tags.
 if(['donor_report','opposition_watch','rapid_response'].includes(request.report_type)&&!selected.recommended_actions.length){
  selected.recommended_actions=[...selected.tasks,...selected.rapid_responses,...selected.signals].slice(0,5).map(r=>({id:`review-${r.id??'record'}`,title:`Review: ${cleanReportText(r.title||r.name||'selected source record')}`,why:cleanReportText(r.description||r.summary||r.purpose||'Review the underlying source before acting.'),expected_impact:'VoterSpheres review suggestion; not an externally verified outcome.',state:r.state??null,workspace_id:r.workspace_id??null,source:r.source||'Selected operational evidence',source_record_id:r.id??null}));
 }
 const blocks=plan.blocks.map(([key,title])=>({key,title,loaded_scoped_count:selected[key].length,records:selected[key].slice(0,10)}));
 const health=mission.source_health&&typeof mission.source_health==='object'?mission.source_health:{};
 const limitations=[
  'Report sections use bounded Mission Control presentation collections, not a complete database extract. Counts describe loaded selected rows, not nationwide totals.',
  'Scope requires explicit state/workspace fields. Untagged or ambiguous rows are excluded from scoped reports. No firmwide pressure score is relabeled as a scoped score.',
  'This generator does not fetch a donor ledger, independently verify opposition relationships, reconcile FEC payments, or infer current vendor/client relationships.',
 ];
 if(request.report_type==='donor_report')limitations.push('Donor-ledger contributions, receipts, cash on hand and reconciled fundraising totals are unavailable from this report source. Fundraising keyword matches are review leads, not verified donations.');
 if(request.report_type==='opposition_watch')limitations.push('Opposition selection uses explicit opposition/opponent/attack/contrast tags or text. No reference party is supplied, so this is not an outside-party or conflict certification.');
 if(request.report_type==='rapid_response')limitations.push('No response time window is certified. Source timestamps are displayed when supplied; missing owners, deadlines and source links remain missing.');
 if(request.state)limitations.push(`Only explicit ${request.state} rows are included; National and other-state rows are not substituted.`);
 if(request.workspace_id)limitations.push(`Only rows explicitly associated with workspace ${request.workspace_id} are included. Workspace summary metrics may include additional internal context and are not recomputed here.`);
 if(mission.degraded||mission.unavailable_sources?.length)limitations.push('Mission Control reports degraded or unavailable sources. Empty selections do not establish absence of activity.');
 if(!Object.keys(health).length)limitations.push('Upstream source-health metadata was not supplied. Completeness cannot be established.');
 const counts=blocks.map(b=>`${b.records.length} ${b.title.toLowerCase()} rows`).join('; ');
 const executive_summary=`${REPORT_TYPES[request.report_type]}: ${plan.focus} Scope: ${request.state||'all returned states'}${request.workspace_id?`, workspace ${request.workspace_id}`:''}. Selected evidence: ${counts}. ${blocks.every(b=>!b.records.length)?'No matching evidence was available; this is a data gap, not a zero-activity finding.':''}`;
 const sections={generator_version:REPORT_GENERATOR_VERSION,report_type:request.report_type,scope:{state:request.state,workspace_id:request.workspace_id},focus:plan.focus,executive_summary,blocks,limitations,source_health:health};
 for(const b of blocks)sections[b.key]=b.records;
 const lines=[`# ${request.title}`,`Report type: ${REPORT_TYPES[request.report_type]}`,`Generated: ${new Date(generatedAt).toLocaleString('en-US',{timeZone:'America/Chicago'})} America/Chicago`,`Scope: ${request.state||'All returned states'}${request.workspace_id?`; workspace ${request.workspace_id}`:''}`,'','## Assessment',executive_summary];
 for(const b of blocks){lines.push('',`## ${b.title}`);if(!b.records.length){lines.push('No matching records were available in the loaded source collections. This does not establish zero activity.');continue;}
  b.records.forEach((r,i)=>{
   lines.push(`${i+1}. ${cleanReportText(r.title||r.name||r.contact_name||r.recommendation||'Source record')}`);
   for(const [label,field]of [['Type','type'],['Description','description'],['Summary','summary'],['Reason','why'],['Proposed review impact','expected_impact'],['Purpose','purpose'],['Status','status'],['Priority','priority'],['Risk','risk'],['Owner','assigned_to'],['Owner name','owner'],['Contact','contact_name'],['Due','due_date'],['Observed','observed_at'],['Updated','updated_at'],['Created','created_at'],['State','state'],['Source','source'],['Response strategy','response_strategy'],['Narrative','narrative_summary'],['Next action','action'],['Workspace pressure','pressure_score'],['Open tasks','open_tasks'],['Signals','signals']])if(r[field]!==undefined&&r[field]!==null&&typeof r[field]!=='object')lines.push(`   ${label}: ${cleanReportText(r[field])}`);
   const u=r.url||r.source_url;if(typeof u==='string'){try{const p=new URL(u);if(['https:','http:'].includes(p.protocol)&&!p.username&&!p.password)lines.push(`   Source URL: ${p.href}`);}catch{}}
   if(Array.isArray(r.recommended_actions))for(const a of r.recommended_actions)if(typeof a==='string')lines.push(`   Proposed action: ${cleanReportText(a)}`);
   if(r.id!==undefined)lines.push(`   Source record ID: ${cleanReportText(r.id)}`);
  });
 }
 lines.push('','## Coverage and limitations',...limitations.map(l=>`- ${l}`));
 return {reportBody:lines.join('\n'),executiveSummary:executive_summary,sections,sourceSnapshot:{generator_version:REPORT_GENERATOR_VERSION,report_type:request.report_type,scope:sections.scope,generated_at:generatedAt,upstream_generated_at:mission.generated_at??mission.updated_at??null,source_health:health,selection:blocks.map(b=>({key:b.key,loaded_scoped_count:b.loaded_scoped_count,included_count:b.records.length})),limitations}};
}
