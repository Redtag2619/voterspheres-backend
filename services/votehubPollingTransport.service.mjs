/** VoteHub 5.7.1 transport. No database imports, mutations, or fallback data. */
export const VOTEHUB_ENDPOINT = "https://polling.votehub.com/polls";
const LEGACY_ENDPOINT = "https://api.votehub.com/polls";
export const MAX_LIMIT = 500;
const RETRYABLE_HTTP = new Set([408, 429, 500, 502, 503, 504]);
const RETRYABLE_NETWORK = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "ECONNABORTED", "EAI_AGAIN", "ERR_NETWORK"]);
const MAX_RETRIES = 2;
const plainRecord = x => x !== null && typeof x === "object" && !Array.isArray(x);
const string = x => String(x ?? "").trim();
const fail = code => Object.assign(new Error(code), { code });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const dateOnly = s => {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + "T00:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === s ? s : null;
};
function pollDate(item) {
  // Same field precedence as the existing normalizer. The provider documents end_date.
  const value = [item.end_date, item.field_end, item.endDate, item.date]
    .find(x => x !== undefined && x !== null && x !== "");
  if (typeof value !== "string") return null;
  if (dateOnly(value)) return value;
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : null;
}
function pollId(item) {
  const value = [item.id, item.poll_id, item.pollId, item.external_id, item.uuid]
    .find(x => x !== undefined && x !== null && x !== "");
  return typeof value === "string" || typeof value === "number" ? string(value) : "";
}
export function buildVoteHubRequest({pollType="", subject="", pollster="", fromDate="", limit=500}={}, env=process.env) {
  const raw = string(env.VOTEHUB_POLLING_API_URL) || VOTEHUB_ENDPOINT;
  // Recognize the exact retired legacy URL, not an arbitrary host/proxy.
  // API keys never leave the documented provider origin.
  const endpoint = raw === LEGACY_ENDPOINT || raw === LEGACY_ENDPOINT + "/" || raw === VOTEHUB_ENDPOINT + "/"
    ? VOTEHUB_ENDPOINT : raw;
  if (endpoint !== VOTEHUB_ENDPOINT) throw fail("VOTEHUB_ENDPOINT_UNSUPPORTED");
  const n = Number(limit);
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_LIMIT) throw fail("VOTEHUB_LIMIT_OUT_OF_RANGE");
  const start = string(fromDate);
  if (start && !dateOnly(start)) throw fail("VOTEHUB_START_DATE_INVALID");
  const timeout = Number(env.VOTEHUB_TIMEOUT_MS || 30000);
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120000) throw fail("VOTEHUB_TIMEOUT_INVALID");
  const type = string(pollType);
  const params = {
    ...(type && type.toLowerCase() !== "all" ? {poll_type:type} : {}),
    ...(string(subject) ? {subject:string(subject)} : {}),
    ...(string(pollster) ? {pollster:string(pollster)} : {}),
    ...(start ? {start_date:start} : {}),
    limit:n, offset:0,
  };
  const headers = {Accept:"application/json", "User-Agent": string(env.VOTEHUB_USER_AGENT) || "VoterSpheres/5.7.1"};
  const apiKey = string(env.VOTEHUB_API_KEY);
  if (apiKey) headers["X-API-Key"] = apiKey;
  return {endpoint, config:{params, timeout, headers, maxRedirects:0, responseType:"json"}};
}
export function validateVoteHubPage(payload, params) {
  // No silent [] on an incompatible or error-shaped response.
  if (!plainRecord(payload) || !Array.isArray(payload.items) ||
      !Number.isSafeInteger(payload.total) || payload.total < 0) throw fail("VOTEHUB_RESPONSE_INVALID");
  const items = payload.items;
  if (items.length !== Math.min(params.limit, payload.total)) throw fail("VOTEHUB_PAGE_LENGTH_MISMATCH");
  const seen = new Set();
  for (const poll of items) {
    if (!plainRecord(poll)) throw fail("VOTEHUB_POLL_INVALID");
    const id = pollId(poll);
    if (!id || seen.has(id)) throw fail("VOTEHUB_POLL_ID_MISSING_OR_DUPLICATED");
    seen.add(id);
    if (params.start_date) {
      const end = pollDate(poll);
      if (!end || end < params.start_date) throw fail("VOTEHUB_POLL_OUTSIDE_REQUESTED_WINDOW");
    }
    // Existing answer parsing and cycle guard remain authoritative.
  }
  return {items, total:payload.total};
}
const classify = error => {
  const status = error?.response?.status;
  if (Number.isInteger(status) && status >= 100 && status <= 599) {
    return {code:status === 410 ? "VOTEHUB_HTTP_410_ENDPOINT_GONE" : "VOTEHUB_HTTP_" + status,
      retryable:RETRYABLE_HTTP.has(status), status};
  }
  const code = error?.code;
  return {code:RETRYABLE_NETWORK.has(code) ? "VOTEHUB_NETWORK_" + code : "VOTEHUB_REQUEST_FAILED",
    retryable:RETRYABLE_NETWORK.has(code), status:null};
};
function retryDelay(error, attempt) {
  const raw = error?.response?.headers?.["retry-after"];
  if (typeof raw === "string" || typeof raw === "number") {
    const s = String(raw);
    const ms = /^\d+$/.test(s) ? Number(s)*1000 : Date.parse(s)-Date.now();
    // Never retry earlier than a provider's valid delay; stop rather than exceed bound.
    if (Number.isFinite(ms) && ms > 15000) return null;
    if (Number.isFinite(ms) && ms >= 0) return Math.max(ms, 1000);
  }
  return 1000 * 2 ** attempt;
}
export async function fetchVoteHubPage(options={}, {http,env=process.env,sleep=pause}={}) {
  if (typeof http?.get !== "function") throw fail("VOTEHUB_HTTP_CLIENT_REQUIRED");
  const {endpoint, config} = buildVoteHubRequest(options,env);
  for (let attempt=0; attempt<=MAX_RETRIES; attempt++) {
    let response;
    try {
      response = await http.get(endpoint, config);
    } catch (error) {
      const classification = classify(error);
      const delay = retryDelay(error,attempt);
      if (!classification.retryable || attempt===MAX_RETRIES || delay===null) throw fail(classification.code);
      await sleep(delay);
      continue;
    }
    if (response?.status !== 200) throw fail("VOTEHUB_UNEXPECTED_HTTP_STATUS");
    const page = validateVoteHubPage(response.data, config.params);
    return {...page, http_attempts:attempt+1, limit:config.params.limit, start_date:config.params.start_date ?? null,
      api_key_configured:Boolean(config.headers["X-API-Key"])};
  }
  throw fail("VOTEHUB_REQUEST_FAILED");
}
export async function requestVoteHubPolls(options={}, dependencies={}) {
  return (await fetchVoteHubPage(options,dependencies)).items;
}
