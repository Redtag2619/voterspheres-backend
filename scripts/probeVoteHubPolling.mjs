/** Probe the exact production transport, without loading the DB pool. */
import dotenv from "dotenv";
import axios from "axios";
import { fetchVoteHubPage, MAX_LIMIT } from "../services/votehubPollingTransport.service.mjs";
dotenv.config({quiet:true});
const get = name => process.argv.slice(2).find(x=>x.startsWith("--"+name+"="))?.slice(name.length+3);
try {
  if (process.argv.slice(2).some(x=>!/^--(?:limit|from-date)=/.test(x))) throw new Error("INVALID_PROBE_ARGUMENT");
  const page = await fetchVoteHubPage({limit:get("limit") ?? 1,fromDate:get("from-date") ?? ""},{http:axios});
  const first = page.items[0];
  const fieldTypes = x => x && typeof x==="object" ? Object.fromEntries(Object.keys(x).sort().map(k=>[k, x[k]===null?"null":Array.isArray(x[k])?"array":typeof x[k]])) : {};
  const firstAnswers = Array.isArray(first?.answers) ? first.answers : [];
  const answerItems = page.items.filter(x=>Array.isArray(x.answers) && x.answers.length > 0).length;
  console.log(JSON.stringify({
    ok:true, mode:"provider_only_read", build:"5.7.1", endpoint:"https://polling.votehub.com/polls",
    api_key_configured:page.api_key_configured,http_status:200,http_attempts:page.http_attempts,
    start_date:page.start_date,limit:page.limit,total:page.total,items_received:page.items.length,
    rows_with_nonempty_answers:answerItems, first_poll_fields:first?Object.keys(first).sort():[], first_poll_field_types:fieldTypes(first),
    first_answer_fields:firstAnswers[0] && typeof firstAnswers[0]==="object"?Object.keys(firstAnswers[0]).sort():[], first_answer_field_types:fieldTypes(firstAnswers[0]),
    database_connections:0,database_writes:0
  },null,2));
  if (page.items.length>0 && answerItems===0) process.exitCode=2;
} catch(error) {
  const code = error?.code;
  console.log(JSON.stringify({ok:false,mode:"provider_only_read",build:"5.7.1",
    code:typeof code==="string"&&/^VOTEHUB_[A-Z0-9_]{1,80}$/.test(code)?code:"PROBE_FAILED",
    max_limit:MAX_LIMIT,database_connections:0,database_writes:0},null,2));
  process.exitCode=1;
}
