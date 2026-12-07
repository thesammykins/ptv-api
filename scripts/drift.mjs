// Compares every recorded fixture in contract/fixtures with the contract
// (Swagger plus overlay) and prints each difference: undeclared fields, missing
// or null required fields, and wrong types. Exits 1 when anything differs.
// Refresh the fixtures first with `npm run record-fixtures`.
import { readdirSync, readFileSync } from "node:fs";
import { loadContract, refName } from "./contract.mjs";

const { definitions, required } = loadContract();
const dir = new URL("../contract/fixtures/", import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
if (files.length === 0) {
  console.error("no fixtures; run npm run record-fixtures");
  process.exit(2);
}

const typeOf = (value) => (Array.isArray(value) ? "array" : value === null ? "null" : typeof value);
const expected = { integer: "number", number: "number", string: "string", boolean: "boolean", array: "array", object: "object" };

function walk(def, value, path, out) {
  const schema = definitions[def];
  if (typeOf(value) !== "object") {
    out.add(`${path || "body"}: expected ${def} object, got ${typeOf(value)}`);
    return;
  }
  const props = schema.properties ?? {};
  for (const key of Object.keys(value)) if (!(key in props)) out.add(`${path}.${key}: not in ${def}`);
  for (const key of required[def] ?? []) {
    if (value[key] === undefined || value[key] === null) out.add(`${path}.${key}: required by overlay but ${value[key] === null ? "null" : "missing"}`);
  }
  for (const [key, prop] of Object.entries(props)) check(prop, value[key], `${path}.${key}`, out);
}

function check(prop, value, path, out) {
  if (value === undefined || value === null) return;
  if (prop.$ref) return walk(refName(prop.$ref), value, path, out);
  const want = expected[prop.type];
  if (want && typeOf(value) !== want) {
    out.add(`${path}: expected ${prop.type}, got ${typeOf(value)}`);
    return;
  }
  if (prop.type === "integer" && !Number.isInteger(value)) out.add(`${path}: expected integer, got ${value}`);
  if (prop.type === "array" && prop.items) value.forEach((item) => check(prop.items, item, `${path}[]`, out));
  if (prop.type === "object" && typeof prop.additionalProperties === "object") {
    for (const item of Object.values(value)) check(prop.additionalProperties, item, `${path}{}`, out);
  }
}

let differing = 0;
for (const file of files) {
  const fixture = JSON.parse(readFileSync(new URL(file, dir), "utf8"));
  const out = new Set();
  if (fixture.status !== 200) out.add(`HTTP ${fixture.status}`);
  else walk(fixture.definition, fixture.body, "", out);
  if (out.size > 0) differing++;
  console.log(`${out.size === 0 ? "ok   " : "DRIFT"} ${file} (${fixture.definition}, recorded ${fixture.recorded_at})`);
  for (const line of out) console.log(`      ${line}`);
}
console.log(`${files.length - differing}/${files.length} fixtures match the contract`);
process.exit(differing > 0 ? 1 : 0);
