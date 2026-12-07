# AGENTS.md

`@thesammykins/ptv-api` is a TypeScript client for the PTV Timetable API v3 only. It does not read GTFS Schedule or GTFS Realtime. Published version: 0.1.0 (npm, February 2026).

## Build and check

- `npm ci`, then `npm run lint` (tsc), `npm run build` (tsup, ESM + CJS + d.ts).
- `npm run test:e2e` calls the live API and reads the developer ID from `PTV_DEV_ID` or its alias `PTV_USER_ID`, and the key from `PTV_API_KEY`. Report a missing variable instead of substituting another one.
- Never print the developer ID, the key, or a signed URL (it carries `devid` and `signature`).

## The contract

- The source of truth is the Swagger document at `https://timetableapi.ptv.vic.gov.au/swagger/docs/v3`: 26 GET paths. Swagger marks no response field as required, so every `required` field in `src/schemas` is an assumption; confirm it against a live response before tightening a schema.
- Signing: uppercase hex `HMAC-SHA1(key, path + "?" + query)`, with `devid` already in the query and `&signature=` appended last (`src/request.ts`).
- A `/` inside a path segment, such as a search term like "Bourke St/Spencer St", breaks the signature even when percent-encoded.
- `route_type` is 0 train, 1 tram, 2 bus, 3 V/Line, 4 night bus.
- `healthcheck()` is an alias of `routeTypes()`; v3 has no health endpoint.
- Live responses differ from Swagger, checked December 2026: many declared strings, numbers and booleans arrive as `null` (outlet business hours, `vehicle_descriptor.description`/`length`, most of `stop_accessibility`), `/v3/runs/{run_ref}/route_type/{route_type}` returns a `runs` array rather than `run`, `/v3/routes` returns `routes`, and stop details carry undeclared fields such as `stop_contact`, `stop_ticket` and `operating_hours`. Shape schemas from recorded live responses, not from Swagger alone.
- `expand` accepts integer codes and names in any case (`3`, `Run`, `run` all work).

## Public API as it is today

- `new PTVClient(devId, apiKey, { baseUrl?, fetch?, timeout? })`. The README's object constructor, its `requestManager` option and several method names it lists do not exist; read `src/client.ts`, not the README.
- Positional argument order differs between methods: `departures(routeType, stopId)`, `stopDetails(stopId, routeType)`, `stopsOnRoute(routeId, routeType)`.
- `RequestManager` (`src/request-manager.ts`) deduplicates identical in-flight URLs and backs off after 429/5xx without retrying.
