// Read-only readiness check. No imports of application routes, pools or providers.
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
export const REQUIRED = Object.freeze({
  candidate_profiles: Object.freeze("id candidate_id created_at updated_at campaign_website official_website office_address campaign_address phone email chief_of_staff_name campaign_manager_name finance_director_name political_director_name press_contact_name press_contact_email facebook_url x_url instagram_url youtube_url linkedin_url tiktok_url contact_source_url source_label admin_locked locked_fields contact_confidence scraped_pages is_verified verified_by verified_at internal_notes last_scraped_at".split(" ")),
  vendors: Object.freeze("id vendor_name name category status state city website email phone services capabilities coverage_area campaign_name candidate_name firm_name office contract_value notes source source_updated_at created_at updated_at".split(" ")),
  tasks: Object.freeze("id firm_id title state status metadata updated_at".split(" ")),
  candidates: Object.freeze(["id"])
});
export const INDEXES = Object.freeze([
  {relation:"candidate_profiles",column:"candidate_id",unique:true},
  ...["state","category","status"].map(column=>({relation:"vendors",column,unique:false}))
].map(Object.freeze));
const fail = code=>Object.assign(Error(code),{code});
const RELATIONS = Object.keys(REQUIRED);
const CATALOG_SQL = `
SELECT w.name,
       COALESCE(c.relkind IN ('r','p') AND pg_catalog.pg_table_is_visible(c.oid)
         AND pg_catalog.has_table_privilege(c.oid,'SELECT'),false) AS readable_visible_table,
       ARRAY(SELECT a.attname::text FROM pg_catalog.pg_attribute a
         WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
         ORDER BY a.attname) AS columns
FROM unnest($1::text[]) AS w(name)
LEFT JOIN pg_catalog.pg_namespace n ON n.nspname='public'
LEFT JOIN pg_catalog.pg_class c ON c.relnamespace=n.oid AND c.relname=w.name
ORDER BY w.name`;
const INDEX_SQL = `
SELECT EXISTS (
 SELECT 1 FROM pg_catalog.pg_index i
 JOIN pg_catalog.pg_class c ON c.oid=i.indrelid
 JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attname=$2
 JOIN pg_catalog.pg_class ic ON ic.oid=i.indexrelid
 JOIN pg_catalog.pg_am am ON am.oid=ic.relam
 WHERE n.nspname='public' AND c.relname=$1 AND i.indisvalid AND i.indisready AND i.indislive
 AND i.indnkeyatts=1 AND i.indkey[0]=a.attnum
 AND i.indpred IS NULL AND i.indexprs IS NULL AND am.amname='btree'
 AND (NOT $3::boolean OR (i.indisunique AND i.indimmediate))
) AS verified`;
export async function verifySchema(client) {
  // A separate lease/client is owned by the caller, and must be discarded on uncertainty.
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  let result;
  try {
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '1s'");
    await client.query("SET LOCAL idle_in_transaction_session_timeout = '10s'");
    if ((await client.query("SHOW transaction_read_only")).rows?.[0]?.transaction_read_only!=="on") throw fail("SR1332A_READ_ONLY_NOT_VERIFIED");
    const {rows} = await client.query(CATALOG_SQL,[RELATIONS]);
    if(!Array.isArray(rows)||rows.length!==RELATIONS.length||new Set(rows.map(r=>r.name)).size!==rows.length||
      rows.some(r=>!RELATIONS.includes(r.name)||typeof r.readable_visible_table!=="boolean"||!Array.isArray(r.columns)||r.columns.some(c=>typeof c!=="string")||new Set(r.columns).size!==r.columns.length)) throw fail("SR1332A_INVALID_CATALOG");
    const relations=RELATIONS.map(name=>{
      const row=rows.find(r=>r.name===name);
      return {name,readable_visible_table:row.readable_visible_table,required_columns:REQUIRED[name].length,missing_columns:REQUIRED[name].filter(c=>!row.columns.includes(c))};
    });
    const indexes=[];
    for(const {relation,column,unique} of INDEXES){
      const r=await client.query(INDEX_SQL,[relation,column,unique]);
      if(r.rows?.length!==1||typeof r.rows[0]?.verified!=="boolean") throw fail("SR1332A_INVALID_CATALOG");
      indexes.push({relation,column,unique,verified:r.rows[0].verified});
    }
    result={read_only_transaction_confirmed:true,relations,indexes,ready:relations.every(r=>r.readable_visible_table&&!r.missing_columns.length)&&indexes.every(r=>r.verified)};
  } finally {
    // A failed rollback is never reported as a successful read.
    try {await client.query("ROLLBACK");}catch{throw fail("SR1332A_ROLLBACK_FAILED");}
  }
  return result;
}
const base={phase:"SR.1.3.3.2A",build:"SR1332A-READ-PATH-OPTIMIZATION-1",database_writes:0,schema_changes:0,provider_requests:0,deployments:0,authorization_to_deploy:false,raw_records_exported:0};
async function main(args){
  if(args.length!==1||!["--preview","--audit"].includes(args[0])){
    console.log(JSON.stringify({...base,ok:false,status:"schema_check_stopped",code:"SR1332A_INVALID_ARGUMENT",database_connections:0},null,2));process.exitCode=1;return;
  }
  if(args[0]==="--preview"){
    console.log(JSON.stringify({...base,ok:true,status:"schema_check_plan_ready",database_connections:0,required_relations:RELATIONS},null,2));return;
  }
  let client,connected=false,report,exit=0;
  try{
    process.env.DOTENV_CONFIG_QUIET="true";
    const {default:dotenv}=await import("dotenv");
    dotenv.config({quiet:true});
    if(!process.env.DATABASE_URL)throw fail("SR1332A_DATABASE_CONFIG_REQUIRED");
    const {default:pg}=await import("pg");
    const render=process.env.RENDER==="true"||process.env.NODE_ENV==="production"||process.env.DATABASE_URL.includes("render.com");
    client=new pg.Client({connectionString:process.env.DATABASE_URL,ssl:render?{rejectUnauthorized:false}:false,connectionTimeoutMillis:5000,query_timeout:8000,application_name:"sr1332a_schema_preflight"});
    client.on("error",()=>{});
    await client.connect();connected=true;
    const result=await verifySchema(client);
    report={...base,...result,ok:result.ready,status:result.ready?"read_path_schema_verified":"read_path_schema_review_required",database_connections:1};
    exit=result.ready?0:1;
  }catch(e){exit=1;report={...base,ok:false,status:"schema_check_stopped",database_connections:connected?1:0,code:/^SR1332A_[A-Z_]+$/.test(e?.code||"")?e.code:"SR1332A_DATABASE_CHECK_FAILED"};}
  finally{
    if(client)try{await client.end();}catch{exit=1;report={...base,ok:false,status:"schema_check_stopped",database_connections:connected?1:0,code:"SR1332A_CONNECTION_CLOSE_FAILED"};}
  }
  console.log(JSON.stringify(report,null,2));process.exitCode=exit;
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) await main(process.argv.slice(2));
