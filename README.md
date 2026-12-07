# @thesammykins/ptv-api

Typed client for the [PTV Timetable API v3](https://www.ptv.vic.gov.au/footer/data-and-reporting/datasets/ptv-timetable-api/). It covers all 26 paths in PTV's Swagger document, signs requests, spaces and retries them, and validates responses with schemas checked against recorded live responses.

It does not read GTFS Schedule or GTFS Realtime.

## Install

```sh
npm install @thesammykins/ptv-api
```

Node.js 20 or later. One runtime dependency: [zod](https://zod.dev).

## Credentials

Request a developer ID and signing key by emailing `APIKeyRequest@ptv.vic.gov.au` with the subject "PTV Timetable API - request for key".

`PTV.fromEnv()` reads:

- the developer ID from `PTV_TIMETABLE_DEV_ID`, or the aliases `PTV_USER_ID`, `PTV_API_USERID`, `PTV_DEV_ID`;
- the signing key from `PTV_TIMETABLE_API_KEY`, or the alias `PTV_API_KEY`.

Its error names the variable that is missing.

## Usage

```ts
import { PTV, RouteType, stopId, isPTVError } from "@thesammykins/ptv-api";

const ptv = PTV.fromEnv();
// or: new PTV({ devId, apiKey, timeoutMs, retry, limiter, onSchemaDrift })

const { items } = await ptv.departures.list({
  routeType: RouteType.Train,
  stopId: stopId(1071), // Flinders Street
  maxResults: 5,
  expand: ["run", "route"],
});
for (const d of items) console.log(d.when, d.route?.route_name, d.run?.destination_name, d.platform_number);
```

Every method takes one options object, and every method accepts `signal` to cancel it.

### Methods

| Method | Path |
|---|---|
| `routeTypes.list()` | `/v3/route_types` |
| `routes.list({ routeTypes?, name? })` | `/v3/routes` |
| `routes.get({ routeId })` | `/v3/routes/{route_id}` |
| `search({ term, routeTypes?, near?, … })` | `/v3/search/{search_term}` |
| `departures.list({ routeType, stopId, routeId?, … })` | `/v3/departures/route_type/{route_type}/stop/{stop_id}[/route/{route_id}]` |
| `stops.near({ lat, lon, … })` | `/v3/stops/location/{latitude},{longitude}` |
| `stops.onRoute({ routeId, routeType, … })` | `/v3/stops/route/{route_id}/route_type/{route_type}` |
| `stops.get({ stopId, routeType, include? })` | `/v3/stops/{stop_id}/route_type/{route_type}` |
| `directions.forRoute({ routeId })` | `/v3/directions/route/{route_id}` |
| `directions.get({ directionId, routeType? })` | `/v3/directions/{direction_id}[/route_type/{route_type}]` |
| `disruptions.list({ routeTypes?, modes?, status? })` | `/v3/disruptions` |
| `disruptions.forRoute({ routeId, stopId? })` | `/v3/disruptions/route/{route_id}[/stop/{stop_id}]` |
| `disruptions.forStop({ stopId })` | `/v3/disruptions/stop/{stop_id}` |
| `disruptions.get({ disruptionId })` | `/v3/disruptions/{disruption_id}` |
| `disruptions.modes()` | `/v3/disruptions/modes` |
| `runs.forRoute({ routeId, routeType? })` | `/v3/runs/route/{route_id}[/route_type/{route_type}]` |
| `runs.get({ runRef, routeType? })` | `/v3/runs/{run_ref}[/route_type/{route_type}]` |
| `patterns.get({ runRef, routeType, … })` | `/v3/pattern/run/{run_ref}/route_type/{route_type}` |
| `outlets.list()` | `/v3/outlets` |
| `outlets.near({ lat, lon, maxDistance? })` | `/v3/outlets/location/{latitude},{longitude}` |
| `fares.estimate({ minZone, maxZone, … })` | `/v3/fare_estimate/min_zone/{minZone}/max_zone/{maxZone}` |

`departures.list` and `patterns.get` also return `items`: each departure joined to its expanded `run`, `route`, `stop`, `direction` and `disruptions`, with `when` set to the estimate when PTV has one.

### IDs

Inputs take branded IDs so a route ID cannot be passed as a stop ID, and a GTFS ID cannot be passed as a PTV ID. Wrap literals with `stopId()`, `routeId()`, `directionId()`, `disruptionId()` and `runRef()`. IDs from responses are already branded. `RouteType` holds the mode codes: `Train` 0, `Tram` 1, `Bus` 2, `VLine` 3, `NightBus` 4.

### Errors

Every failure is a `PTVError` with a `kind`: `config`, `auth`, `bad_request`, `not_found`, `rate_limited`, `server`, `timeout`, `network`, `aborted` or `invalid_response`. It also carries `status`, `endpoint` (the path only), PTV's `apiMessage`, and `attempts`. No field holds the developer ID, the key or a signed URL.

```ts
try {
  await ptv.disruptions.list({ routeTypes: [RouteType.Train] });
} catch (e) {
  if (isPTVError(e) && e.kind === "auth") console.error(e.apiMessage);
}
```

### Requests

- Requests are spaced by a limiter: by default 2 at once and 200 ms between starts. Pass `limiter: createLimiter({ … })` to several clients to share one.
- `timeoutMs` (default 10 s) covers one attempt and starts when the request is sent, not while it waits in the queue.
- 429, 502, 503, 504 and network errors are retried up to 3 attempts. A 429 honours `Retry-After` and pauses the whole queue. Set `retry: false` to turn this off.
- Identical requests in flight share one fetch.

### Schema drift

PTV's live responses differ from its Swagger document: many fields are `null`, some keys are named differently, and stop details carry undeclared fields. The schemas allow `null` everywhere except IDs, names and scheduled times. When a response still differs, the client returns it and calls `onSchemaDrift({ endpoint, field, message })` once per field. A missing top-level collection or a wrong ID type throws `invalid_response`.

### Known PTV behaviour

- A `/` in a search term breaks PTV's signature, so `search` sends it as a space. PTV's search then often finds nothing for two street names together, such as "Bourke St Spencer St"; search for one of them.
- `runs.get` with `routeType` 0 answers 400 for some Metro run refs. Leave `routeType` out for those.
- `outlets.list` ignores `maxResults` and returns every outlet.

## Migrating from 0.1.0

1.0.0 has no compatibility layer. Responses keep their snake_case fields; calls change as follows.

| 0.1.0 | 1.0.0 |
|---|---|
| `new PTVClient(devId, apiKey, opts)` | `new PTV({ devId, apiKey, … })` or `PTV.fromEnv()` |
| `healthcheck()`, `routeTypes()` | `routeTypes.list()` |
| `routes(opts)`, `route(id)` | `routes.list()`, `routes.get()` |
| `search(term, opts)` | `search({ term, … })` |
| `departures(rt, stop, opts)`, `departuresForRoute(rt, stop, route, opts)` | `departures.list({ …, routeId? })` |
| `stopsNearby`, `stopsOnRoute`, `stopDetails` | `stops.near`, `stops.onRoute`, `stops.get` |
| `directions`, `directionsById`, `directionsByIdAndType` | `directions.forRoute`, `directions.get` |
| `disruptions`, `disruptionsForRoute`, `disruptionsForStop`, `disruptionById`, `disruptionModes` | `disruptions.list`, `.forRoute`, `.forStop`, `.get`, `.modes` |
| `runs`, `runsForRoute`, `runByRef`, `runByRefAndType` | `runs.forRoute`, `runs.get` |
| `stoppingPattern` | `patterns.get` |
| `outlets`, `outletsNearby` | `outlets.list`, `outlets.near` |
| `fareEstimate` | `fares.estimate` |
| `PTVAuthError` and the other subclasses | `PTVError` with `kind` |
| `RequestManager` | `limiter` option (`createLimiter()`) |
| `expand: ["VehicleDescriptor"]` | `expand: ["vehicleDescriptor"]` |
| `disruption_status: "current"` | `status: "current"` |

## Development

```sh
npm ci
npm run lint      # tsc
npm run build     # tsup: ESM, CJS and types
npm run generate  # rewrite src/schemas from contract/swagger-v3.json and contract/overlay.json
npm run record-fixtures  # call every path live and save contract/fixtures (needs credentials)
npm run drift     # compare contract/fixtures with the contract
```

## License

MIT. Timetable API data is licensed from Public Transport Victoria under CC BY 4.0.
