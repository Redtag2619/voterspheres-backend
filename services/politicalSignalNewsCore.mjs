import { assertFirmExists, boundedLimit, requireIndex, insertAtomically, safeArticleUrl, integrityError } from "./politicalSignalIntegrity.mjs";

export const DEFAULT_FEEDS = Object.freeze([
  "https://news.google.com/rss/search?q=2026+election+campaign+politics&hl=en-US&gl=US&ceid=US:en",
  "https://news.google.com/rss/search?q=Senate+race+2026+politics&hl=en-US&gl=US&ceid=US:en",
  "https://news.google.com/rss/search?q=governor+race+2026+politics&hl=en-US&gl=US&ceid=US:en",
  "https://news.google.com/rss/search?q=campaign+fundraising+FEC+politics&hl=en-US&gl=US&ceid=US:en"
]);

const NEGATIVE_TERMS = [
  "scandal", "investigation", "lawsuit", "ethics", "fraud", "criminal",
  "attack", "controversy", "backlash", "resigns", "indicted", "probe",
  "collapse", "trouble", "crisis", "delay", "failed", "negative"
];

const POSITIVE_TERMS = [
  "surge", "endorsement", "momentum", "leads", "wins", "raises",
  "record", "strong", "growth", "boost", "advantage", "popular"
];

const ISSUE_TERMS = [
  "economy", "immigration", "abortion", "education", "healthcare",
  "crime", "taxes", "housing", "energy", "border", "democracy"
];

const STATE_NAMES = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California",
  CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia",
  FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana",
  ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan",
  MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota",
  OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota",
  TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont",
  VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin",
  WY: "Wyoming"
};

function text(value = "") {
  return String(value ?? "").trim();
}

function stripXml(value = "") {
  return text(value)
    .replace(/<!\[CDATA\[/g, "")
    .replace(/\]\]>/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function extractTag(itemXml, tag) {
  const match = itemXml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return stripXml(match?.[1] || "");
}

function parseRssItems(xml = "") {
  const items = xml.match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi) || [];

  return items
    .map((item) => ({
      title: extractTag(item, "title"),
      summary: extractTag(item, "description"),
      url: extractTag(item, "link"),
      published_at: extractTag(item, "pubDate"),
      source: extractTag(item, "source") || "News RSS"
    }));
}

function detectState(content = "") {
  // Conservative full-name hint, not certified geography; no lowercase
  // state abbreviations (e.g. "in", "or", "me").
  const hits = Object.entries(STATE_NAMES).filter(([,name]) =>
    new RegExp(`\\b${name}\\b`, "i").test(content));
  return hits.length === 1 ? hits[0][0] : null;
}

function scoreNarrative(item = {}) {
  const content = `${item.title || ""} ${item.summary || ""}`.toLowerCase();

  const negativeHits = NEGATIVE_TERMS.filter((term) => content.includes(term));
  const positiveHits = POSITIVE_TERMS.filter((term) => content.includes(term));
  const issueHits = ISSUE_TERMS.filter((term) => content.includes(term));

  let score = 35 + negativeHits.length * 14 + issueHits.length * 4 - positiveHits.length * 5;
  score = Math.max(0, Math.min(100, Math.round(score)));

  const direction =
    negativeHits.length > positiveHits.length ? "negative" :
    positiveHits.length > negativeHits.length ? "positive" :
    "neutral";

  const severity =
    score >= 82 ? "critical" :
    score >= 65 ? "high" :
    score >= 42 ? "medium" :
    "low";

  const risk =
    score >= 82 ? "Critical" :
    score >= 65 ? "High" :
    score >= 42 ? "Elevated" :
    "Stable";

  return {
    score,
    risk,
    severity,
    direction,
    negativeHits,
    positiveHits,
    issueHits
  };
}


export function selectedFeeds(value) {
 if(value===undefined)return [...DEFAULT_FEEDS];
 if(!Array.isArray(value)||value.length===0||value.length>DEFAULT_FEEDS.length||
    value.some(v=>typeof v!=="string"||!DEFAULT_FEEDS.includes(v))||
    new Set(value).size!==value.length)throw integrityError("NI12_UNAPPROVED_FEED");
 return [...value];
}
export const RSS_REQUEST_OPTIONS=Object.freeze({
 timeout:15000,maxRedirects:0,proxy:false,maxContentLength:2097152,maxBodyLength:2097152,
 responseType:"text",headers:Object.freeze({"User-Agent":"VoterSpheres/1.0","Accept":"application/rss+xml, application/xml, text/xml"})
});
export function readFeed(body,limit) {
 if(typeof body!=="string"||Buffer.byteLength(body,"utf8")>2097152||/<!DOCTYPE|<!ENTITY/i.test(body)||
    !/<rss(?:\s|>)/i.test(body)||!/<channel(?:\s|>)/i.test(body)||!/<\/channel\s*>/i.test(body)||!/<\/rss\s*>/i.test(body))
    throw integrityError("NI12_INVALID_RSS",502);
 const openings=(body.match(/<item(?:\s[^>]*)?>/gi)||[]).length;
 const closings=(body.match(/<\/item>/gi)||[]).length;
 const parsed=parseRssItems(body);
 if(openings!==closings||parsed.length!==openings)throw integrityError("NI12_INVALID_RSS",502);
 return parsed.slice(0,limit);
}
function observation(item,feed){
 const url=safeArticleUrl(item.url);
 if(!url||Buffer.byteLength("news:"+url,"utf8")>2048||!item.title||item.title.length>2000)return null;
 const date=item.published_at?new Date(item.published_at):null;
 const published=date&&Number.isFinite(date.getTime())&&date.getTime()<=Date.now()?date.toISOString():null;
 const narrative=scoreNarrative(item);
 return {signal_type:"news",source:item.source||"News RSS",title:`Narrative signal: ${item.title}`,
  summary:String(item.summary||`News narrative signal detected from ${item.source}.`).slice(0,20000),
  state:detectState(`${item.title} ${item.summary}`),severity:narrative.severity,signal_score:narrative.score,risk:narrative.risk,url,observed_at:published,
  metadata:{dedupe_key:"news:"+url,feed_url:feed,narrative_direction:narrative.direction,classification_method:"keyword_heuristic_unverified",negative_terms:narrative.negativeHits,positive_terms:narrative.positiveHits,issue_terms:narrative.issueHits,published_at:published,ingestion_method:"approved_rss_ni12"}};
}
function requestFailure(error){
 const raw=error?.response?.status;
 const http_status=Number.isInteger(raw)&&raw>=100&&raw<=599?raw:null;
 const failure_code=http_status===429?"rate_limited":http_status!==null?"http_failed":
  ["ECONNABORTED","ETIMEDOUT","ERR_CANCELED"].includes(error?.code)?"timeout":"request_failed";
 return {failure_code,http_status};
}
export function createNewsImporter(db,fetchFeed) {
 return async function ingest({firmId,feeds,limitPerFeed}={}){
  const sources=selectedFeeds(feeds),limit=boundedLimit(limitPerFeed,25,100);
  const tenant=await assertFirmExists(db,firmId);
  await requireIndex(db); // no provider request before the scoped index is available
  const outcomes=[];let scanned=0,inserted=0,skipped=0,withheld=0,failed=0,writeFailed=false;
  for(const feed of sources){
    if(writeFailed){outcomes.push({feed,status:"not_attempted_after_write_failure",started_at:null,finished_at:null,failure_code:null,http_status:null,scanned:0,inserted:0,skipped:0,withheld:0,failed:0});continue;}
    const outcome={feed,status:"completed",started_at:new Date().toISOString(),finished_at:null,failure_code:null,http_status:null,scanned:0,inserted:0,skipped:0,withheld:0,failed:0};
    outcomes.push(outcome);
    try {
    let items;
    let response;
    try {response=await fetchFeed(feed,RSS_REQUEST_OPTIONS);}
    catch(error) {Object.assign(outcome,requestFailure(error),{status:"source_failed"});continue;}
    const status=response?.status;
    outcome.http_status=Number.isInteger(status)&&status>=100&&status<=599?status:null;
    if(outcome.http_status!==null&&(outcome.http_status<200||outcome.http_status>=300)){
      outcome.status="source_failed";outcome.failure_code=outcome.http_status===429?"rate_limited":"http_failed";continue;
    }
    try {items=readFeed(response?.data,limit);}
    catch {outcome.status="source_failed";outcome.failure_code="rss_rejected";continue;}
    for(const item of items){
      scanned++;outcome.scanned++;
      const row=observation(item,feed);
      if(!row){withheld++;outcome.withheld++;continue;}
      try {
        if(await insertAtomically(db,tenant,row)){inserted++;outcome.inserted++;}
        else {skipped++;outcome.skipped++;}
      }catch {failed++;outcome.failed++;outcome.status="write_failed";outcome.failure_code="signal_write_failed";writeFailed=true;break;}
    }
    if(!items.length)outcome.status="no_source_items";
    }finally{outcome.finished_at=new Date().toISOString();}
  }
  const complete=outcomes.filter(o=>["completed","no_source_items"].includes(o.status)).length;
  const anyFailure=complete!==sources.length;
  const status=anyFailure?(complete||inserted||skipped?"partial_failure":"source_or_write_failed"):inserted?"import_complete":scanned?"no_new_records":"no_source_items";
  return {ok:!anyFailure,status,source:"News Narrative",firm_id:tenant,scanned,inserted,skipped,withheld,failed,
    feeds_requested:sources.length,feeds_completed:complete,feeds_failed:outcomes.filter(o=>["source_failed","write_failed"].includes(o.status)).length,
    feeds_not_attempted:outcomes.filter(o=>o.status==="not_attempted_after_write_failure").length,
    feed_results:outcomes,classification_method:"keyword_heuristic_unverified",updated_at:new Date().toISOString()};
 };
}
