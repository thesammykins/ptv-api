// Calls every Timetable API v3 path with real credentials and saves each
// response to contract/fixtures/<name>.json for scripts/drift.mjs.
// Credentials: PTV_TIMETABLE_DEV_ID and PTV_TIMETABLE_API_KEY (or their
// aliases PTV_USER_ID, PTV_API_USERID, PTV_DEV_ID and PTV_API_KEY). Neither
// is written to disk or printed. Arrays and maps are cut to 20 entries.
import { createHmac } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { loadContract } from "./contract.mjs";

const env = process.env;
const devId = ["PTV_TIMETABLE_DEV_ID", "PTV_USER_ID", "PTV_API_USERID", "PTV_DEV_ID"].map((n) => env[n]).find(Boolean);
const apiKey = ["PTV_TIMETABLE_API_KEY", "PTV_API_KEY"].map((n) => env[n]).find(Boolean);
if (!devId || !apiKey) {
  console.error("missing PTV_TIMETABLE_DEV_ID or PTV_TIMETABLE_API_KEY (or their aliases)");
  process.exit(2);
}
const { responses } = loadContract();
const dir = new URL("../contract/fixtures/", import.meta.url);
mkdirSync(dir, { recursive: true });

async function call(path, query = "") {
  const q = `${query ? `${query}&` : ""}devid=${devId}`;
  const signature = createHmac("sha1", apiKey).update(`${path}?${q}`).digest("hex").toUpperCase();
  const res = await fetch(`https://timetableapi.ptv.vic.gov.au${path}?${q}&signature=${signature}`);
  const text = await res.text();
  await new Promise((r) => setTimeout(r, 250));
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { non_json: text.slice(0, 200) };
  }
  return { status: res.status, body };
}

const cut = (value) => {
  if (Array.isArray(value)) return value.slice(0, 20).map(cut);
  if (value && typeof value === "object") {
    const entries = Object.entries(value);
    const isMap = entries.length > 0 && entries.every(([k]) => /^\d+$/.test(k));
    return Object.fromEntries((isMap ? entries.slice(0, 20) : entries).map(([k, v]) => [k, cut(v)]));
  }
  return value;
};

async function record(name, template, path, query = "") {
  const { status, body } = await call(path, query);
  const definition = responses[template];
  if (!definition) throw new Error(`unknown template ${template}`);
  const fixture = { request: { template, path, query }, status, definition, recorded_at: new Date().toISOString(), body: cut(body) };
  writeFileSync(new URL(`${name}.json`, dir), `${JSON.stringify(fixture, null, 1)}\n`);
  console.log(`${status} ${name}`);
  return body;
}

const departures = await record(
  "departures-stop",
  "/v3/departures/route_type/{route_type}/stop/{stop_id}",
  "/v3/departures/route_type/0/stop/1071",
  "max_results=3&expand=0",
);
const tramDepartures = await record(
  "departures-tram-vehicle",
  "/v3/departures/route_type/{route_type}/stop/{stop_id}",
  "/v3/departures/route_type/1/stop/2077",
  "max_results=2&expand=3&expand=6&expand=7",
);
const runRef = departures.departures?.[0]?.run_ref;
const routeId = departures.departures?.[0]?.route_id ?? 1;
await record(
  "departures-stop-route",
  "/v3/departures/route_type/{route_type}/stop/{stop_id}/route/{route_id}",
  `/v3/departures/route_type/0/stop/1071/route/${routeId}`,
  "max_results=2",
);
await record("route-types", "/v3/route_types", "/v3/route_types");
await record("routes-list", "/v3/routes", "/v3/routes", "route_types=1");
await record("routes-get", "/v3/routes/{route_id}", "/v3/routes/1");
await record("search", "/v3/search/{search_term}", "/v3/search/Flinders%20Street");
await record("stops-near", "/v3/stops/location/{latitude},{longitude}", "/v3/stops/location/-37.8183,144.9671", "max_results=5");
await record("stops-on-route", "/v3/stops/route/{route_id}/route_type/{route_type}", "/v3/stops/route/1/route_type/0");
await record(
  "stops-get",
  "/v3/stops/{stop_id}/route_type/{route_type}",
  "/v3/stops/1071/route_type/0",
  "stop_location=true&stop_amenities=true&stop_accessibility=true&stop_contact=true&stop_ticket=true&stop_staffing=true&stop_disruptions=true",
);
await record("directions-route", "/v3/directions/route/{route_id}", "/v3/directions/route/1");
await record("directions-get", "/v3/directions/{direction_id}", "/v3/directions/1");
await record("directions-get-by-type", "/v3/directions/{direction_id}/route_type/{route_type}", "/v3/directions/1/route_type/0");
const disruptions = await record("disruptions-list", "/v3/disruptions", "/v3/disruptions", "route_types=0");
await record("disruptions-route", "/v3/disruptions/route/{route_id}", "/v3/disruptions/route/1");
await record("disruptions-route-stop", "/v3/disruptions/route/{route_id}/stop/{stop_id}", "/v3/disruptions/route/1/stop/1071");
await record("disruptions-stop", "/v3/disruptions/stop/{stop_id}", "/v3/disruptions/stop/1071");
const disruptionId = Object.values(disruptions.disruptions ?? {}).flat()[0]?.disruption_id;
if (disruptionId) await record("disruptions-get", "/v3/disruptions/{disruption_id}", `/v3/disruptions/${disruptionId}`);
await record("disruption-modes", "/v3/disruptions/modes", "/v3/disruptions/modes");
await record("fare-estimate", "/v3/fare_estimate/min_zone/{minZone}/max_zone/{maxZone}", "/v3/fare_estimate/min_zone/1/max_zone/2");
await record("outlets-list", "/v3/outlets", "/v3/outlets", "max_results=3");
await record("outlets-near", "/v3/outlets/location/{latitude},{longitude}", "/v3/outlets/location/-37.8183,144.9671", "max_distance=500&max_results=3");
await record("runs-route", "/v3/runs/route/{route_id}", "/v3/runs/route/1");
await record("runs-route-by-type", "/v3/runs/route/{route_id}/route_type/{route_type}", "/v3/runs/route/1/route_type/0");
if (runRef) {
  await record("runs-get", "/v3/runs/{run_ref}", `/v3/runs/${runRef}`, "expand=0");
  await record("pattern", "/v3/pattern/run/{run_ref}/route_type/{route_type}", `/v3/pattern/run/${runRef}/route_type/0`, "expand=0");
}
// Some Metro run refs answer 400 with route type 0; try each until one works.
for (const d of departures.departures ?? []) {
  const { status } = await call(`/v3/runs/${d.run_ref}/route_type/0`);
  if (status === 200) {
    await record("runs-get-by-type", "/v3/runs/{run_ref}/route_type/{route_type}", `/v3/runs/${d.run_ref}/route_type/0`, "expand=0");
    break;
  }
}
const tramRun = tramDepartures.departures?.[0]?.run_ref;
if (tramRun) {
  await record("runs-get-tram-vehicle", "/v3/runs/{run_ref}/route_type/{route_type}", `/v3/runs/${tramRun}/route_type/1`, "expand=0");
}
