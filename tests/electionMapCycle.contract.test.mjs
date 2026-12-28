import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Load the actual checked-in route and service with isolated dependency adapters.
// No database, application server, authentication credentials or provider calls.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-map-cycle-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
function put(name, content) {
  const destination = path.join(dir, name);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, content);
}
put("package.json", '{"type":"module"}');
for (const name of ["routes/intelligence.routes.js", "services/intelligence.service.js"]) {
  put(name, fs.readFileSync(path.join(root, name), "utf8"));
}
put("db/pool.js", `
export const state = { calls: [], rows: [], fail: false, leak: false };
export const pool = { query: async (sql, params) => {
  state.calls.push({sql,params});
  if (state.fail) throw Object.assign(new Error("sensitive simulated database error"),{code:"MOCK_FAILURE"});
  return { rows: state.leak ? state.rows : state.rows.filter(row => row.election_year === params[0]).slice(0,params.at(-1)) };
} };
`);
put("utils/electionCycle.js", `
export function configuredFederalElectionCycle(){ return 2026; }
export function normalizeFederalElectionCycle(value,{fallback}={}){return Number(value ?? fallback);}
`);
put("services/legacyDashboardReadScope.js", `
export function dashboardReadQuery(sql,params,read){return read(sql,params);}
export function withDashboardReads(fn){return fn();}
`);
put("services/pacCoverageRead.js", "export async function applyPacCoverage(_pool,rows){return rows;}");
put("services/dashboardDonorRead.js", "export function donorReadRequest(){throw Error('Unexpected donor query');}");
put("services/crossSignalIntelligence.service.js", "export function dispatchCrossSignalAlerts(){} export function getCrossSignalIntelligence(){}");
put("middleware/authorization.middleware.js", "export function requirePlatformOperator(){}");
put("node_modules/express/package.json", '{"type":"module","exports":"./index.js"}');
put("node_modules/express/index.js", `
export default {Router(){return { handlers:new Map(),
  get(path,...handlers){this.handlers.set(path,handlers.at(-1));},
  post(){} };}};
`);
const load = name => import(pathToFileURL(path.join(dir,name)).href);
const { state } = await load("db/pool.js");
const { getIntelligenceMap } = await load("services/intelligence.service.js");
const { default: router } = await load("routes/intelligence.routes.js");

const row = (year,state,office,receipts,id) => ({
  candidate_id: id, name: id, state, office, party: "N/A",
  receipts, cash_on_hand: receipts / 2, election_year: year,
  source: "FEC", source_updated_at: "2026-01-01", source_payload: {}
});
function reset() {
  state.calls.length = 0; state.fail = false; state.leak = false;
  state.rows = [
    row(2026,"MI","Senate",200000,"MI-26"),
    row(2026,"LA","House",100000,"LA-26"),
    row(2028,"CA","House",500000,"CA-28"),
    row(2030,"TX","Senate",600000,"TX-30")
  ];
}
async function route(query) {
  const output = { status: 200, headers: {}, body: null };
  const res = {
    set(k,v){output.headers[k] = v;return this;},
    status(code){output.status = code;return this;},
    json(body){output.body = body;return this;}
  };
  await router.handlers.get("/map")({query},res);
  return output;
}
test("explicit cycles bind to fundraising_live election_year; overlays and candidates carry the selected year", async () => {
  reset();
  for (const [year,expected] of [[2026,["MI","LA"]],[2028,["CA"]],[2030,["TX"]],[2032,[]]]) {
    const result = await route({cycle:String(year)});
    assert.equal(result.status,200); assert.equal(result.headers["Cache-Control"],"no-store");
    assert.equal(result.body.ok,true); assert.equal(result.body.cycle,year);
    assert.deepEqual(result.body.battlegrounds.map(group=>group.state),expected);
    assert.equal(result.body.candidate_rows_considered,expected.length);
    assert.equal(result.body.candidate_row_limit,1000);
    assert.equal(result.body.candidate_row_limit_reached,false);
    for (const group of result.body.battlegrounds) {
      assert.equal(group.cycle,year);
      assert(group.candidates.every(candidate=>candidate.election_year===year));
    }
    const query = state.calls.at(-1);
    assert.match(query.sql,/WHERE election_year = \$1/);
    assert.deepEqual(query.params,[year,1000]);
    assert.doesNotMatch(query.sql,/\b(INSERT|UPDATE|DELETE|ALTER)\b/i);
  }
});
test("legacy no-argument dashboards retain configured default; explicit year overrides it", async () => {
  reset();
  const previous = process.env.FEC_DEFAULT_CYCLE;
  process.env.FEC_DEFAULT_CYCLE = "2028";
  try {
    const legacy = await getIntelligenceMap();
    assert.equal(legacy.cycle,2028); assert.equal(legacy.summary.trackedStates,1);
    assert.equal((await route({})).body.cycle,2028);
    const chosen = await route({cycle:"2026"});
    assert.equal(chosen.body.cycle,2026); assert.equal(chosen.body.summary.trackedStates,2);
  } finally {
    if (previous === undefined) delete process.env.FEC_DEFAULT_CYCLE;
    else process.env.FEC_DEFAULT_CYCLE = previous;
  }
});
test("invalid query values fail before reads, including duplicate and nested values", async () => {
  reset();
  for (const cycle of ["", "2027", "2024", "2034", " 2026", "2026.0", ["2026"], {cycle:"2026"}, null]) {
    assert.equal((await route({cycle})).status,400);
  }
  assert.equal(state.calls.length,0);
});
test("totals and five-candidate overlay cap are unchanged and row-limit metadata is accurate", async () => {
  reset();
  state.rows = Array.from({length:1000},(_,i)=>row(2026,"MI","House",1000+i,"ID-"+i));
  const result = await route({cycle:"2026"});
  const group = result.body.battlegrounds[0];
  assert.equal(result.status,200); assert.equal(result.body.candidate_rows_considered,1000);
  assert.equal(result.body.candidate_row_limit_reached,true);
  assert.equal(group.totalReceipts,state.rows.reduce((sum,r)=>sum+r.receipts,0));
  assert.equal(group.candidates.length,5); assert.equal(group.candidates[0].name,"ID-999");
});
test("database failures and cross-cycle responses fail closed without leaking input or fake empty coverage", async () => {
  reset();
  state.fail = true;
  const failed = await route({cycle:"2028"});
  assert.equal(failed.status,503); assert.equal(failed.body.ok,false);
  assert(!JSON.stringify(failed.body).includes("sensitive"));
  const legacy = await getIntelligenceMap();
  assert.equal(legacy.ok,false); assert.equal(legacy.summary.overlays,0);
  state.fail = false; state.leak = true;
  const mixed = await route({cycle:"2028"});
  assert.equal(mixed.status,503); assert.equal(mixed.body.ok,false);
});
