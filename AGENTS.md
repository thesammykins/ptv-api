# AGENTS.md

`@thesammykins/ptv-api` is a TypeScript client for the PTV Timetable API v3 only. It does not read GTFS Schedule or GTFS Realtime. The source is 1.0.0; npm still has 0.1.0, and publishing or deprecating needs the owner's approval.

## Build and check

- `npm ci`, then `npm run lint` (tsc) and `npm run build` (tsup: ESM, CJS, d.ts).
- There is no test suite, by the owner's choice. Prove changes against the live API with throwaway scripts outside the repository, and with `npm run drift`.
- Credentials: the developer ID is `PTV_TIMETABLE_DEV_ID` (aliases `PTV_USER_ID`, `PTV_API_USERID`, `PTV_DEV_ID`) and the signing key is `PTV_TIMETABLE_API_KEY` (alias `PTV_API_KEY`). These match the ptv CLI. Report a missing variable instead of substituting another one.
- Never print the developer ID, the key, or a signed URL (it carries `devid` and `signature`).

## Layout

- `src/client.ts`: the `PTV` class. One resource namespace per Swagger tag, one options object per method.
- `src/http/transport.ts`: signing, in-flight sharing, retries, per-attempt timeout, validation and drift reporting. `src/http/limiter.ts`: request spacing.
- `src/ids.ts`: `RouteType` and the branded ID types. `src/errors.ts`: `PTVError` and `scrub`.
- `src/schemas/generated.ts` and `types.ts` are generated. Do not edit them; edit `contract/` and run `npm run generate`.

## The contract

- `contract/swagger-v3.json` is a copy of `https://timetableapi.ptv.vic.gov.au/swagger/docs/v3` (26 GET paths). Swagger marks nothing required or nullable and is wrong in places.
- `contract/overlay.json` records where the live API differs, each entry citing the fixture that shows it, plus which fields are required and which are branded IDs. Only IDs, names and scheduled times are required.
- `contract/fixtures/` holds recorded live responses. To check the contract: `npm run record-fixtures`, then `npm run drift`. When drift reports a field, add it to the overlay with the type the fixture shows and regenerate.
- Signing: uppercase hex `HMAC-SHA1(key, path + "?" + query)`, with `devid` already in the query and `&signature=` appended last.
- A `/` inside a path segment breaks the signature even when percent-encoded; `search` sends it as a space.
- `expand` and `disruption_status` are sent as Swagger's integer codes.
- Known live behaviour, checked December 2026: `/v3/routes` returns `routes` (Swagger says `route`); `/v3/runs/{ref}/route_type/{type}` returns `runs`; about half of Metro run refs answer 400 with route type 0; `/v3/outlets` ignores `max_results`.
