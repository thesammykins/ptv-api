// Loads contract/swagger-v3.json with contract/overlay.json applied. Shared by
// generate-schemas.mjs, record-fixtures.mjs and drift.mjs.
import { readFileSync } from "node:fs";

const read = (name) => JSON.parse(readFileSync(new URL(`../contract/${name}`, import.meta.url), "utf8"));

const withoutEvidence = (props) =>
  Object.fromEntries(Object.entries(props).map(([key, { evidence, ...prop }]) => [key, prop]));

export function loadContract() {
  const swagger = read("swagger-v3.json");
  const overlay = read("overlay.json");
  const definitions = { ...swagger.definitions, ...overlay.definitions };
  for (const [name, props] of Object.entries(overlay.properties)) {
    const base = definitions[name];
    if (!base) throw new Error(`overlay.properties names unknown definition ${name}`);
    definitions[name] = { ...base, properties: { ...base.properties, ...withoutEvidence(props) } };
  }
  const responses = {};
  for (const [path, item] of Object.entries(swagger.paths)) {
    const ref = item.get.responses["200"].schema.$ref.replace("#/definitions/", "");
    responses[path] = overlay.responses[path]?.definition ?? ref;
  }
  const required = Object.fromEntries(Object.entries(overlay.required).filter(([key]) => key !== "$comment"));
  const brands = Object.fromEntries(Object.entries(overlay.brands).filter(([key]) => key !== "$comment"));
  return { definitions, responses, required, brands, typeNames: overlay.typeNames };
}

export const refName = (ref) => ref.replace("#/definitions/", "");
