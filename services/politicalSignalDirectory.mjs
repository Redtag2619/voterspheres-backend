import { positiveFirmId, safeArticleUrl } from "./politicalSignalIntegrity.mjs";

const SCHEMA = "ni13-signal-directory-v1";
export const PAGE_LIMIT = 100;
export const OFFSET_LIMIT = 1000000;
const types = ["news","polling","fundraising","turnout","fec","vendor","mailops","general"];
const states = "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" ");
const directions = ["positive","negative","neutral","unclassified"];
const severities = ["low","medium","high","critical","unclassified"];
const allowed = new Set(["limit","offset","q","state","type","severity","direction","source","from","to"]);
const directionExpression = "CASE WHEN metadata->>'narrative_direction' IN ('positive','negative','neutral') THEN metadata->>'narrative_direction' ELSE 'unclassified' END";
const sexpr = "COALESCE(NULLIF(lower(btrim(severity)),''),'unclassified')";
const typeExpr = "COALESCE(NULLIF(lower(btrim(signal_type)),''),'unclassified')";
const fail=(code,statusCode=400)=>Object.assign(new Error(code),{code,statusCode});
function int(value, fallback,max,min=0){
 if(value===undefined)return fallback;
 if((typeof value!=="number"&&typeof value!=="string")||!/^(0|[1-9]\d*)$/.test(String(value))||!Number.isSafeInteger(Number(value))||Number(value)<min||Number(value)>max)throw fail("NI13_INVALID_PAGINATION");
 return Number(value);
}
function text(value,max){
 if(value===undefined)return "";
 if(typeof value!=="string"||value.length>max||/[\u0000-\u001f\u007f]/.test(value))throw fail("NI13_INVALID_FILTER");
 return value.trim();
}
function date(value){
 const s=text(value,10);if(!s)return "";
 if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||Number(s.slice(0,4))<1900||Number(s.slice(0,4))>2100)throw fail("NI13_INVALID_DATE");
 const d=new Date(s+"T00:00:00.000Z");
 if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==s)throw fail("NI13_INVALID_DATE");
 return s;
}
export function normalizeQuery(scope,query={}){
 if(!["all","news"].includes(scope)||!query||Array.isArray(query)||typeof query!=="object"||Object.keys(query).some(k=>!allowed.has(k)))throw fail("NI13_INVALID_QUERY");
 const q={limit:int(query.limit,50,PAGE_LIMIT,1),offset:int(query.offset,0,OFFSET_LIMIT),q:text(query.q,120),state:text(query.state,12).toUpperCase(),type:text(query.type,40).toLowerCase(),severity:text(query.severity,16).toLowerCase(),direction:text(query.direction,16).toLowerCase(),source:text(query.source,120),from:date(query.from),to:date(query.to)};
 if(q.state&&!states.includes(q.state)&&q.state!=="UNKNOWN")throw fail("NI13_INVALID_STATE");
 if(q.type&&!types.includes(q.type)&&q.type!=="other")throw fail("NI13_INVALID_TYPE");
 if(q.severity&&!severities.includes(q.severity))throw fail("NI13_INVALID_SEVERITY");
 if(q.direction&&(!directions.includes(q.direction)||scope!=="news"))throw fail("NI13_INVALID_DIRECTION");
 if(scope==="news"&&q.type&&q.type!=="news")throw fail("NI13_INVALID_SCOPE");
 if(q.from&&q.to&&q.from>q.to)throw fail("NI13_INVALID_DATE_RANGE");
 return q;
}
const scopeCondition=scope=>scope==="news"?" AND signal_type='news'":"";
export function buildDirectoryQueries(scope,firmId,query){
 const tenant=positiveFirmId(firmId),q=normalizeQuery(scope,query);
 const where=["firm_id=$1"+scopeCondition(scope)],params=[tenant];
 const add=(s,value)=>{params.push(value);where.push(s.replaceAll("?",`$${params.length}`));};
 if(q.q)add("strpos(lower(concat_ws(' ',title,summary,source,signal_type,state,county)),lower(?::text))>0",q.q);
 if(q.source)add("strpos(lower(COALESCE(source,'')),lower(?::text))>0",q.source);
 if(q.state==="UNKNOWN")where.push("(state IS NULL OR btrim(state)='')");
 else if(q.state)add("upper(btrim(state))=?",q.state);
 if(q.type==="other")where.push(`${typeExpr} NOT IN ('news','polling','fundraising','turnout','fec','vendor','mailops','general')`);
 else if(q.type)add(`${typeExpr}=?`,q.type);
 if(q.severity==="unclassified")where.push(`${sexpr} NOT IN ('low','medium','high','critical')`);
 else if(q.severity)add(`${sexpr}=?`,q.severity);
 if(q.direction)add(`(${directionExpression})=?`,q.direction);
 if(q.from)add("observed_at >= ?::date",q.from);
 if(q.to)add("observed_at < (?::date + INTERVAL '1 day')",q.to);
 const filter=where.join(" AND ");
 const inventory=`/* NI13 inventory */
 SELECT COUNT(*)::int AS total,COUNT(*) FILTER(WHERE signal_type='news')::int AS news,
 COUNT(*) FILTER(WHERE signal_type IS DISTINCT FROM 'news')::int AS non_news,
 COUNT(*) FILTER(WHERE ${typeExpr} IN ('fec','fundraising'))::int AS fec_or_fundraising,
 COUNT(*) FILTER(WHERE ${sexpr}='critical')::int AS critical,
 COUNT(*) FILTER(WHERE ${sexpr}='high')::int AS high,
 COUNT(*) FILTER(WHERE NULLIF(btrim(url),'') IS NOT NULL)::int AS stored_url_count,
 COUNT(*) FILTER(WHERE observed_at IS NULL)::int AS missing_observed,
 MAX(observed_at)::text AS latest_observed_at,
 MAX(created_at)::text AS latest_recorded_at
 ${scope==="news"?`,COUNT(*) FILTER(WHERE (${directionExpression})='positive')::int AS positive,
 COUNT(*) FILTER(WHERE (${directionExpression})='negative')::int AS negative,
 COUNT(*) FILTER(WHERE (${directionExpression})='neutral')::int AS neutral,
 COUNT(*) FILTER(WHERE (${directionExpression})='unclassified')::int AS unclassified`:""}
 FROM public.political_signals WHERE firm_id=$1${scopeCondition(scope)}`;
 const coverage=`/* NI13 coverage */
 WITH sources AS (
  SELECT NULLIF(btrim(source),'') AS source,COUNT(*)::int AS records,MAX(observed_at)::text AS latest_observed_at,MAX(created_at)::text AS latest_recorded_at
  FROM public.political_signals WHERE firm_id=$1${scopeCondition(scope)} GROUP BY NULLIF(btrim(source),'')
 )
 SELECT source,records,latest_observed_at,latest_recorded_at,COUNT(*) OVER()::int AS total_sources
 FROM sources ORDER BY records DESC,source ASC NULLS LAST LIMIT 25`;
 const page=`/* NI13 filtered page */
 WITH matching AS MATERIALIZED (
  SELECT id,firm_id,left(title,500) AS title,left(summary,2500) AS summary,
    length(COALESCE(title,''))>500 OR length(COALESCE(summary,''))>2500 AS text_truncated,
    left(source,160) AS source,${typeExpr} AS signal_type,left(state,32) AS state,left(county,120) AS county,
    CASE WHEN ${sexpr} IN ('low','medium','high','critical') THEN ${sexpr} ELSE 'unclassified' END AS severity,
    left(risk,40) AS risk,signal_score,url,observed_at,created_at,
    ${scope==="news"?`(${directionExpression}) AS narrative_classification, left(metadata->>'published_at',120) AS published_at`:"NULL::text AS narrative_classification,NULL::text AS published_at"}
  FROM public.political_signals WHERE ${filter}
 ), paged AS (
  SELECT * FROM matching ORDER BY observed_at DESC NULLS LAST,created_at DESC NULLS LAST,id DESC
  LIMIT $${params.length+1} OFFSET $${params.length+2}
 )
 SELECT (SELECT COUNT(*)::int FROM matching) AS total_matching,
 COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.observed_at DESC NULLS LAST,p.created_at DESC NULLS LAST,p.id DESC) FROM paged p),'[]'::jsonb) AS results`;
 return {q,tenant,inventory,coverage,page,pageParams:[...params,q.limit,q.offset]};
}
function one(r){
 if(!Array.isArray(r?.rows)||r.rows.length!==1)throw fail("NI13_BAD_RESULT",503);
 return r.rows[0];
}
function count(v){if(!Number.isSafeInteger(v)||v<0)throw fail("NI13_BAD_COUNT",503);return v;}
function storedDate(v){
 // Stored timestamp without a timezone. Do not invent a timezone for historic rows.
 if(v===null||v===undefined)return null;
 if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(v))return null;
 return v.replace("T"," ");
}
function publicationDate(v){
 // ISO and explicit-zone RSS dates only. Missing/ambiguous date stays unknown.
 if(typeof v!=="string"||!/(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC)$/i.test(v.trim()))return null;
 const t=new Date(v);return Number.isFinite(t.getTime())?t.toISOString():null;
}
function serialize(row,scope,tenant){
 if(!row||row.firm_id!==tenant||!Number.isSafeInteger(row.id)||row.id<=0||scope==="news"&&row.signal_type!=="news")throw fail("NI13_SCOPE_MISMATCH",503);
 const output={
 id:row.id,title:typeof row.title==="string"?row.title:"",summary:typeof row.summary==="string"?row.summary:"",
 source:typeof row.source==="string"?row.source:null,signal_type:row.signal_type,state:row.state??null,county:row.county??null,
 severity:severities.includes(row.severity)?row.severity:"unclassified",risk:typeof row.risk==="string"?row.risk:null,
 signal_score:Number.isInteger(row.signal_score)&&row.signal_score>=0&&row.signal_score<=100?row.signal_score:null,
 url:safeArticleUrl(row.url),observed_at:storedDate(row.observed_at),recorded_at:storedDate(row.created_at),
 text_truncated:row.text_truncated===true
 };
 if(scope==="news"){
 output.narrative_classification=directions.includes(row.narrative_classification)?row.narrative_classification:"unclassified";
 output.published_at=publicationDate(row.published_at);
 }
 return output;
}
export async function readSignalDirectory(db,{scope,firmId,query}){
 const sql=buildDirectoryQueries(scope,firmId,query); // validate before connection
 let client,begun=false,discard=false;
 try{
 client=await db.connect();
 await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");begun=true;
 await client.query("SET LOCAL statement_timeout='5s'");
 await client.query("SET LOCAL lock_timeout='2s'");
 if(one(await client.query("SELECT current_setting('transaction_read_only') AS read_only")).read_only!=="on")throw fail("NI13_NOT_READ_ONLY",503);
 const raw=one(await client.query(sql.inventory,[sql.tenant]));
 const summary=Object.fromEntries(["total","news","non_news","fec_or_fundraising","critical","high","stored_url_count","missing_observed",...(scope==="news"?directions:[])].map(k=>[k,count(raw[k])]));
 summary.latest_observed_at=storedDate(raw.latest_observed_at);summary.latest_recorded_at=storedDate(raw.latest_recorded_at);
 if(summary.total!==summary.news+summary.non_news||scope==="news"&&(summary.total!==summary.news||directions.reduce((n,k)=>n+summary[k],0)!==summary.total)||["fec_or_fundraising","critical","high","stored_url_count","missing_observed"].some(k=>summary[k]>summary.total)||summary.critical+summary.high>summary.total)throw fail("NI13_BAD_COUNTS",503);
 const cover=(await client.query(sql.coverage,[sql.tenant])).rows;
 if(!Array.isArray(cover)||cover.length>25)throw fail("NI13_BAD_COVERAGE",503);
 const sourceCount=count(cover[0]?.total_sources??0);
 const sources=cover.map(r=>{
 if(count(r.total_sources)!==sourceCount||count(r.records)<1||r.records>summary.total)throw fail("NI13_BAD_COVERAGE",503);
 return {source:typeof r.source==="string"?r.source.slice(0,160):null,records:r.records,latest_observed_at:storedDate(r.latest_observed_at),latest_recorded_at:storedDate(r.latest_recorded_at)};
 });
 const covered=sources.reduce((n,r)=>n+r.records,0);
 if(sourceCount>summary.total||sources.length!==Math.min(25,sourceCount)||covered>summary.total||sourceCount<=25&&covered!==summary.total)throw fail("NI13_BAD_COVERAGE",503);
 const data=one(await client.query(sql.page,sql.pageParams));
 const matching=count(data.total_matching);
 if(matching>summary.total||!Array.isArray(data.results)||data.results.length!==Math.min(sql.q.limit,Math.max(0,matching-sql.q.offset)))throw fail("NI13_BAD_PAGE",503);
 const results=data.results.map(row=>serialize(row,scope,sql.tenant));
 if(new Set(results.map(r=>r.id)).size!==results.length)throw fail("NI13_DUPLICATE_PAGE",503);
 await client.query("ROLLBACK");begun=false;
 return {ok:true,schema:SCHEMA,scope,filters:sql.q,summary,coverage:{total_sources:sourceCount,returned:sources.length,truncated:sourceCount>sources.length,sources,source_availability_rechecked:false},
 pagination:{limit:sql.q.limit,offset:sql.q.offset,total_matching:matching,total_scope:summary.total,returned:results.length,
 has_previous:sql.q.offset>0,has_next:sql.q.offset+results.length<matching&&sql.q.offset+sql.q.limit<=OFFSET_LIMIT,
 offset_limit:OFFSET_LIMIT,ordering:"observed_at_desc_created_at_desc_id_desc"},
 results,generated_at:new Date().toISOString(),timestamp_basis:"stored_observation_calendar",classification_method:scope==="news"?"stored_keyword_labels_not_independently_verified":null};
 }finally{
 if(begun)try{await client.query("ROLLBACK");}catch{discard=true;}
 if(client)client.release(discard);
 }
}
