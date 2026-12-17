import 'dotenv/config';
import {pool} from '../db/pool.js';
import {readVendorLinkedEvidence} from '../services/vendorLinkedEvidence.js';
const explainPool={connect:async()=>{const client=await pool.connect();return {
 query:async(sql,values)=>{
  if(sql.includes('linked_vendor_rows')){
   await client.query('EXPLAIN '+sql,values);
   return {rows:[{total:0,signature:'a'.repeat(32),records:[]}]};
  }
  return client.query(sql,values);
 },release:error=>client.release(error)
};}};
try{await readVendorLinkedEvidence(explainPool,{vendor:'__schema_validation_only__',cycle:'2026'});console.log(JSON.stringify({ok:true,mode:'read_only_query_plan_check',records_read:0,records_changed:0,note:'EXPLAIN only; no ANALYZE, imports or schema changes.'},null,2));}
catch(error){console.error(JSON.stringify({ok:false,code:error.code||'VENDOR_EVIDENCE_SCHEMA_CHECK_FAILED'},null,2));process.exitCode=1;}
finally{await pool.end();}
