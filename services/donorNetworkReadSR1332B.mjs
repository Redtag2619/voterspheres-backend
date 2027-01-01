// Standalone directory only. Keep the published scope precedence, exact legacy
// suppression, payload identity, and all count/sum/group/limit semantics.
import {financeElectionCycle} from "../utils/financeElectionCycle.js";
import {readMoneyImportCoverage} from "./moneyImportCoverage.js";
const fail=(code,statusCode=503)=>Object.assign(Error(code),{code,statusCode});
export const PAGE_FIELDS=Object.freeze("id donor_name name donor_type state amount relationship_strength candidate_id candidate_name committee_name committee_id occupation employer city source source_updated_at website_url linkedin_url x_url facebook_url phone address_line1 address_line2 postal_code contact_source contact_verified contribution_count".split(" "));
const SEARCH_FIELDS=Object.freeze("donor_name donor_type state candidate_name committee_name occupation employer city postal_code".split(" "));
const filter=a=>`${a}.cycle = $4
 AND ($1 = '' OR COALESCE(${a}.state,'') = $1)
 AND ($2 = '' OR ${SEARCH_FIELDS.map(f=>`COALESCE(${a}.${f},'') ILIKE '%' || $2 || '%'`).join(" OR ")})
 AND ($3 = '' OR COALESCE(${a}.candidate_id,'') = $3)`;
const order="amount DESC NULLS FIRST,id DESC NULLS LAST,source_updated_at DESC NULLS LAST";
const cols=(a,overrides={})=>PAGE_FIELDS.map(f=>Object.hasOwn(overrides,f)?overrides[f]:a?`${a}.${f}`:"NULL").join(",");
const outputSql=`
SELECT 'page' AS row_kind,${cols("p")},NULL::integer AS total_donors,NULL::numeric AS total_amount,NULL::integer AS donor_count
FROM page p
UNION ALL
SELECT 'summary',${cols(null)},COUNT(*)::int,COALESCE(SUM(amount),0)::numeric,NULL::integer FROM matched
UNION ALL
SELECT 'state',${cols(null,{state:"g.state"})},NULL::integer,g.total_amount,g.donor_count
FROM (
 SELECT state,COUNT(*)::int AS donor_count,COALESCE(SUM(amount),0)::numeric AS total_amount
 FROM matched GROUP BY state ORDER BY total_amount DESC,state ASC NULLS LAST LIMIT 50
) g
UNION ALL
SELECT 'committee',${cols(null,{committee_id:"g.committee_id",committee_name:"g.committee_name"})},NULL::integer,g.total_amount,g.donor_count
FROM (
 SELECT committee_id,committee_name,COUNT(*)::int AS donor_count,COALESCE(SUM(amount),0)::numeric AS total_amount
 FROM matched GROUP BY committee_id,committee_name
 ORDER BY total_amount DESC,committee_id ASC NULLS LAST,committee_name ASC NULLS LAST LIMIT 25
) g
ORDER BY row_kind,${order},total_amount DESC NULLS LAST,state ASC NULLS LAST,committee_id ASC NULLS LAST,committee_name ASC NULLS LAST`;

// Published candidates first, using the payload cycle, not an assumption that
// payload and scan years agree. Candidate keys must also occur in the full
// original snapshot committee/cycle universe, including unpublished scans.
// R2: A matching snapshot whose actual scan year equals the checkpoint year
// is itself proof that the key exists. Only keys without that proof need the
// complete universe existence search; CASE keeps the fallback conditional.
// The existing money_published_scan function still decides the winning scan.
// Cross-referenced checkpoints and duplicate references retain view multiplicity.
export const OPTIMIZED_SQL=`
WITH publications AS MATERIALIZED (
 SELECT c.lane,c.cycle,c.published_scan_id,c.published_at,stamp.source_updated_at,
        s.cycle AS scan_cycle
 FROM public.money_import_checkpoints c
 LEFT JOIN public.money_import_scans s ON s.id=c.published_scan_id
 CROSS JOIN LATERAL jsonb_populate_record(NULL::public.donors,
  jsonb_build_object('source_updated_at',c.published_at)) stamp
 WHERE c.published_scan_id IS NOT NULL
), matching AS MATERIALIZED (
 SELECT d.row_id,d.scan_id,d.committee_id AS scope_committee_id,d.amount,
        p.state,p.committee_id,p.committee_name
 FROM public.money_donor_snapshots d
 CROSS JOIN LATERAL jsonb_to_record(d.payload) AS p(
  cycle integer,state text,donor_name text,donor_type text,candidate_name text,
  committee_name text,occupation text,employer text,city text,postal_code text,
  candidate_id text,committee_id text
 )
 WHERE EXISTS (SELECT 1 FROM publications c WHERE c.lane='donors' AND c.published_scan_id=d.scan_id)
 AND ${filter("p")}
), potential_keys AS MATERIALIZED (
 SELECT c.cycle,m.scope_committee_id AS committee_id,
        BOOL_OR(c.scan_cycle=c.cycle) AS same_cycle_witness
 FROM matching m JOIN publications c ON c.published_scan_id=m.scan_id AND c.lane='donors'
 GROUP BY c.cycle,m.scope_committee_id
), committee_cycles AS MATERIALIZED (
 SELECT k.cycle,k.committee_id
 FROM potential_keys k
 WHERE k.committee_id IS NOT NULL AND
       CASE WHEN k.same_cycle_witness THEN TRUE ELSE EXISTS (
        SELECT 1 FROM public.money_import_scans s
        JOIN public.money_donor_snapshots d
          ON d.scan_id=s.id AND d.committee_id=k.committee_id
        WHERE s.cycle=k.cycle
       ) END
), winners AS MATERIALIZED (
 SELECT cycle,committee_id,public.money_published_scan('donors',cycle,committee_id) AS scan_id
 FROM committee_cycles
), matched AS MATERIALIZED (
 SELECT d.id,NULL::integer AS snapshot_row_id,NULL::timestamptz AS published_at,
        d.source_updated_at,d.amount,d.state,d.committee_id,d.committee_name
 FROM public.donors d
 WHERE ${filter("d")}
 AND (d.source IS DISTINCT FROM 'fec_schedule_a' OR NOT EXISTS (
  SELECT 1 FROM publications c WHERE c.lane='donors' AND c.cycle=d.cycle
 ))
 UNION ALL
 SELECT -m.row_id,m.row_id,c.published_at,c.source_updated_at,
        m.amount,m.state,m.committee_id,m.committee_name
 FROM matching m JOIN winners w ON w.scan_id=m.scan_id AND w.committee_id=m.scope_committee_id
 JOIN publications c ON c.published_scan_id=m.scan_id
), page_keys AS MATERIALIZED (
 SELECT * FROM matched ORDER BY ${order} LIMIT $5
), page AS (
 SELECT d.* FROM page_keys k JOIN public.donors d ON k.snapshot_row_id IS NULL AND d.id=k.id
 UNION ALL
 SELECT donor.* FROM page_keys k
 JOIN public.money_donor_snapshots d ON d.row_id=k.snapshot_row_id
 CROSS JOIN LATERAL jsonb_populate_record(NULL::public.donors,
  d.payload || jsonb_build_object('id',-d.row_id,'amount',d.amount,'contribution_count',d.contributions,
   'source_updated_at',k.published_at,'updated_at',k.published_at)) donor
)
${outputSql}`;

// Independent of the optimized winner/filter logic: the authoritative current
// view is evaluated once, with the same deterministic tie-breaks and output.
export const REFERENCE_SQL=`
WITH matched AS MATERIALIZED (
 SELECT ${cols("d")}
 FROM public.donors_read d
 WHERE ${filter("d")}
), page AS (
 SELECT * FROM matched ORDER BY ${order} LIMIT $5
)
${outputSql}`;

export function parseDonorNetworkQuery(query={}){
 if(!query||typeof query!=="object"||Array.isArray(query))throw fail("INVALID_DONOR_NETWORK_SCOPE",400);
 const text=(key,max)=>{
  const v=query[key];
  if(v==null)return "";
  if(typeof v!=="string"||v.length>max||v.includes("\0"))throw fail("INVALID_DONOR_NETWORK_SCOPE",400);
  return v.trim();
 };
 const state=text("state",64),search=text("search",500),candidate=text("candidate_id",128);
 // Preserve historical cycle range/default and literal legacy state/candidate
 // matches, including wildcard ILIKE semantics for search.
 const cycle=financeElectionCycle(query.cycle);
 const raw=query.limit;
 if(raw!=null&&(!["number","string"].includes(typeof raw)||String(raw).trim().length>32))throw fail("INVALID_DONOR_NETWORK_SCOPE",400);
 const parsed=raw==null||String(raw).trim()===""?250:Number(raw);
 if(!Number.isFinite(parsed)||!Number.isInteger(parsed))throw fail("INVALID_DONOR_NETWORK_SCOPE",400);
 const limit=Math.max(1,Math.min(parsed||250,500));
 return {cycle,state,search,candidate,limit,params:[state,search,candidate,cycle,limit]};
}
export function selectDonorNetworkSql(mode=process.env.DONOR_NETWORK_QUERY_MODE||"optimized"){
 if(mode==="optimized")return OPTIMIZED_SQL;
 if(mode==="legacy")return REFERENCE_SQL;
 throw fail("INVALID_DONOR_NETWORK_MODE");
}
const count=n=>Number.isSafeInteger(n)&&n>=0;
const numeric=n=>n===null||((typeof n==="string"||typeof n==="number")&&Number.isFinite(Number(n))&&String(n).trim()!=="");
export function partitionDonorRows(rows,limit){
 if(!Array.isArray(rows)||rows.length>limit+76)throw fail("DONOR_NETWORK_INVALID_RESULT");
 const results=[],states=[],committees=[];let summary;
 for(const row of rows){
  if(!row||!PAGE_FIELDS.every(f=>Object.hasOwn(row,f)))throw fail("DONOR_NETWORK_INVALID_RESULT");
  switch(row.row_kind){
   case "page":
    if(!numeric(row.amount)||row.id==null)throw fail("DONOR_NETWORK_INVALID_RESULT");
    results.push(Object.fromEntries(PAGE_FIELDS.map(f=>[f,row[f]])));break;
   case "summary":
    if(summary||!count(row.total_donors)||!numeric(row.total_amount)||row.total_amount===null)throw fail("DONOR_NETWORK_INVALID_RESULT");
    summary={total_donors:row.total_donors,total_amount:row.total_amount};break;
   case "state":
   case "committee": {
    if(!count(row.donor_count)||!numeric(row.total_amount)||row.total_amount===null)throw fail("DONOR_NETWORK_INVALID_RESULT");
    const group={donor_count:row.donor_count,total_amount:row.total_amount};
    if(row.row_kind==="state")states.push({state:row.state,...group});
    else committees.push({committee_id:row.committee_id,committee_name:row.committee_name,...group});
    break;
   }
   default:throw fail("DONOR_NETWORK_INVALID_RESULT");
  }
 }
 if(!summary||results.length!==Math.min(summary.total_donors,limit)||states.length>50||committees.length>25||
    states.reduce((n,g)=>n+g.donor_count,0)>summary.total_donors||committees.reduce((n,g)=>n+g.donor_count,0)>summary.total_donors)throw fail("DONOR_NETWORK_INVALID_RESULT");
 return {results,summary,stateBreakdown:states,committeeBreakdown:committees};
}
export function serializeNetwork(data,coverage,cycle){
 return {cycle,coverage:"Published FEC disclosure scopes or legacy snapshot; inspect import_coverage for scope and progress.",
  import_coverage:coverage,
  results:data.results.map(r=>({...r,amount:Number(r.amount||0),contribution_count:Number(r.contribution_count||1)})),
  summary:{total_donors:data.summary.total_donors,total_amount:Number(data.summary.total_amount||0)},
  stateBreakdown:data.stateBreakdown.map(r=>({...r,total_amount:Number(r.total_amount||0)})),
  committeeBreakdown:data.committeeBreakdown.map(r=>({...r,total_amount:Number(r.total_amount||0)})),_demo:false};
}
async function lease(pool,ms){
 let timer,expired=false;
 try{return await Promise.race([
  Promise.resolve().then(()=>pool.connect()).then(client=>{
   if(expired){client.release();throw fail("DONOR_NETWORK_BUSY");}return client;
  }),
  new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(fail("DONOR_NETWORK_BUSY"));},ms);})
 ]);}finally{clearTimeout(timer);}
}

export async function readDonorNetwork(pool,query,{mode,leaseTimeoutMs=3000}={}){
 const scope=parseDonorNetworkQuery(query),sql=selectDonorNetworkSql(mode);
 let client,reusable=false;
 try{
  client=await lease(pool,leaseTimeoutMs);
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await client.query("SET LOCAL statement_timeout = '5s'");
  await client.query("SET LOCAL lock_timeout = '1s'");
  await client.query("SET LOCAL idle_in_transaction_session_timeout = '10s'");
  if((await client.query("SHOW transaction_read_only")).rows?.[0]?.transaction_read_only!=="on")throw fail("DONOR_NETWORK_UNAVAILABLE");
  const data=partitionDonorRows((await client.query(sql,scope.params)).rows,scope.limit);
  const coverage=await readMoneyImportCoverage(client,"donors",scope.cycle);
  return serializeNetwork(data,coverage,scope.cycle);
 }catch(error){
  if(error.code==="57014"||error.code==="55P03")throw fail("DONOR_NETWORK_TIMEOUT");
  if(error.code==="DONOR_NETWORK_BUSY")throw error;
  throw fail("DONOR_NETWORK_UNAVAILABLE");
 }finally{
  if(client){
   try{await client.query("ROLLBACK");reusable=true;}catch{reusable=false;}
   client.release(!reusable);
   if(!reusable)throw fail("DONOR_NETWORK_UNAVAILABLE");
  }
 }
}
