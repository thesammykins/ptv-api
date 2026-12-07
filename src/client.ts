import { PTVError } from "./errors.js";
import { createLimiter, type Limiter } from "./http/limiter.js";
import { Transport, type Query, type RetryOptions, type SchemaDriftIssue } from "./http/transport.js";
import type { DirectionId, DisruptionId, RouteId, RouteType, RunRef, StopId } from "./ids.js";
import * as s from "./schemas/generated.js";

const DEFAULT_BASE_URL = "https://timetableapi.ptv.vic.gov.au";

/** Credential variables read by `PTV.fromEnv()`, canonical name first. */
export const DEV_ID_VARIABLES = ["PTV_TIMETABLE_DEV_ID", "PTV_USER_ID", "PTV_API_USERID", "PTV_DEV_ID"] as const;
export const API_KEY_VARIABLES = ["PTV_TIMETABLE_API_KEY", "PTV_API_KEY"] as const;

export interface PTVOptions {
  /** Timetable API developer ID (`devid`). */
  devId: string;
  /** Timetable API signing key. */
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  /** Per attempt, counted from when the request is sent. Default 10 000 ms. */
  timeoutMs?: number;
  /** Retries for 429, 502, 503, 504 and network errors; `false` turns them off. */
  retry?: RetryOptions | false;
  /** Share one limiter between clients. Default: concurrency 2, 200 ms between starts. */
  limiter?: Limiter;
  /** Called once per endpoint and field when a response differs from the schema. */
  onSchemaDrift?: (issue: SchemaDriftIssue) => void;
}

export type CallOptions = { signal?: AbortSignal };

/** Objects the departures and pattern endpoints can return in full. */
export type Expand = "all" | "stop" | "route" | "run" | "direction" | "disruption" | "vehiclePosition" | "vehicleDescriptor";
/** Objects the runs endpoints can return in full. */
export type RunExpand = "all" | "vehiclePosition" | "vehicleDescriptor";

const EXPAND_CODES: Record<Expand, number> = {
  all: 0,
  stop: 1,
  route: 2,
  run: 3,
  direction: 4,
  disruption: 5,
  vehiclePosition: 6,
  vehicleDescriptor: 7,
};
const RUN_EXPAND_CODES: Record<RunExpand, number> = { all: 0, vehiclePosition: 1, vehicleDescriptor: 2 };

export type DisruptionStatus = "current" | "planned";
const DISRUPTION_STATUS_CODES: Record<DisruptionStatus, number> = { current: 0, planned: 1 };

export type StopDetail = "location" | "amenities" | "accessibility" | "contact" | "ticket" | "staffing" | "disruptions";

/** A departure with its expanded objects looked up. */
export type DepartureItem<D> = D & {
  /** Estimated departure when PTV has one, otherwise scheduled. */
  when: Date | undefined;
  run?: s.Run;
  route?: s.RouteWithStatus;
  stop?: s.StopModel | s.StoppingPatternStop;
  direction?: s.Direction;
  disruptions: s.Disruption[];
};

export type DeparturesResult = s.DeparturesResponse & { items: DepartureItem<s.Departure>[] };
export type PatternResult = s.StoppingPattern & { items: DepartureItem<s.PatternDeparture>[] };

/** Client for the PTV Timetable API v3. */
export class PTV {
  private readonly http: Transport;

  constructor(options: PTVOptions) {
    if (!options?.devId || !options?.apiKey) {
      throw new PTVError({ kind: "config", endpoint: "(client)", detail: "devId and apiKey are required" });
    }
    const retry = options.retry === false ? false : { attempts: 3, maxDelayMs: 30_000, ...options.retry };
    this.http = new Transport({
      devId: String(options.devId),
      apiKey: options.apiKey,
      baseUrl: (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, ""),
      fetch: options.fetch ?? globalThis.fetch.bind(globalThis),
      timeoutMs: options.timeoutMs ?? 10_000,
      retry,
      limiter: options.limiter ?? createLimiter(),
      onSchemaDrift: options.onSchemaDrift,
    });
  }

  /**
   * Reads the developer ID from PTV_TIMETABLE_DEV_ID (or PTV_USER_ID,
   * PTV_API_USERID, PTV_DEV_ID) and the key from PTV_TIMETABLE_API_KEY (or
   * PTV_API_KEY).
   */
  static fromEnv(
    options: Omit<PTVOptions, "devId" | "apiKey"> = {},
    env: Record<string, string | undefined> = globalThis.process?.env ?? {},
  ): PTV {
    const pick = (names: readonly string[]) => names.map((name) => env[name]?.trim()).find(Boolean);
    const devId = pick(DEV_ID_VARIABLES);
    const apiKey = pick(API_KEY_VARIABLES);
    const missing = [
      !devId && `${DEV_ID_VARIABLES[0]} (or ${DEV_ID_VARIABLES.slice(1).join(", ")})`,
      !apiKey && `${API_KEY_VARIABLES[0]} (or ${API_KEY_VARIABLES.slice(1).join(", ")})`,
    ].filter(Boolean);
    if (missing.length > 0) {
      throw new PTVError({ kind: "config", endpoint: "(env)", detail: `missing ${missing.join(" and ")}` });
    }
    return new PTV({ ...options, devId: devId!, apiKey: apiKey! });
  }

  readonly routeTypes = {
    /** `/v3/route_types` */
    list: (o: CallOptions = {}) => this.http.get("/v3/route_types", {}, s.RouteTypesResponseSchema, o.signal),
  };

  readonly routes = {
    /** `/v3/routes` */
    list: (o: { routeTypes?: RouteType[]; name?: string } & CallOptions = {}) =>
      this.http.get("/v3/routes", { route_types: o.routeTypes, route_name: o.name }, s.RoutesResponseSchema, o.signal),
    /** `/v3/routes/{route_id}` */
    get: (o: { routeId: RouteId; includeGeopath?: boolean; geopathAt?: Date } & CallOptions) =>
      this.http.get(
        `/v3/routes/${o.routeId}`,
        { include_geopath: o.includeGeopath, geopath_utc: o.geopathAt },
        s.RouteResponseSchema,
        o.signal,
      ),
  };

  /**
   * `/v3/search/{search_term}`. A `/` in the term breaks PTV's signature, so it
   * is sent as a space. PTV returns only routes for numeric or very short terms.
   */
  search(
    o: {
      term: string;
      routeTypes?: RouteType[];
      near?: { lat: number; lon: number; maxDistance?: number };
      includeOutlets?: boolean;
      matchStopBySuburb?: boolean;
      matchRouteBySuburb?: boolean;
      matchStopByGtfsStopId?: boolean;
    } & CallOptions,
  ) {
    const term = o.term.replaceAll("/", " ").split(/\s+/).filter(Boolean).join(" ");
    if (!term) throw new PTVError({ kind: "config", endpoint: "/v3/search", detail: "term is empty" });
    const query: Query = {
      route_types: o.routeTypes,
      latitude: o.near?.lat,
      longitude: o.near?.lon,
      max_distance: o.near?.maxDistance,
      include_outlets: o.includeOutlets,
      match_stop_by_suburb: o.matchStopBySuburb,
      match_route_by_suburb: o.matchRouteBySuburb,
      match_stop_by_gtfs_stop_id: o.matchStopByGtfsStopId,
    };
    return this.http.get(`/v3/search/${encodeURIComponent(term)}`, query, s.SearchResultSchema, o.signal);
  }

  readonly departures = {
    /**
     * `/v3/departures/route_type/{route_type}/stop/{stop_id}`, or
     * `…/route/{route_id}` when `routeId` is set. `items` joins each departure
     * to its expanded run, route, stop, direction and disruptions.
     */
    list: async (
      o: {
        routeType: RouteType;
        stopId: StopId;
        routeId?: RouteId;
        directionId?: DirectionId;
        /** Not accepted together with `routeId`. */
        platforms?: number[];
        from?: Date;
        maxResults?: number;
        includeCancelled?: boolean;
        lookBackwards?: boolean;
        expand?: Expand[];
        includeGeopath?: boolean;
        /** Treat `stopId` as a GTFS stop ID. */
        gtfs?: boolean;
      } & CallOptions,
    ): Promise<DeparturesResult> => {
      let path = `/v3/departures/route_type/${o.routeType}/stop/${o.stopId}`;
      if (o.routeId !== undefined) {
        if (o.platforms?.length) {
          throw new PTVError({ kind: "config", endpoint: path, detail: "platforms cannot be combined with routeId" });
        }
        path += `/route/${o.routeId}`;
      }
      const response = await this.http.get(
        path,
        {
          platform_numbers: o.platforms,
          direction_id: o.directionId,
          gtfs: o.gtfs,
          date_utc: o.from,
          max_results: o.maxResults,
          include_cancelled: o.includeCancelled,
          look_backwards: o.lookBackwards,
          expand: o.expand?.map((e) => EXPAND_CODES[e]),
          include_geopath: o.includeGeopath,
        },
        s.DeparturesResponseSchema,
        o.signal,
      );
      return { ...response, items: joinDepartures(response, response.disruptions ?? {}) };
    },
  };

  readonly stops = {
    /** `/v3/stops/location/{latitude},{longitude}` */
    near: (
      o: {
        lat: number;
        lon: number;
        routeTypes?: RouteType[];
        maxResults?: number;
        maxDistance?: number;
        includeDisruptions?: boolean;
      } & CallOptions,
    ) =>
      this.http.get(
        `/v3/stops/location/${o.lat},${o.lon}`,
        {
          route_types: o.routeTypes,
          max_results: o.maxResults,
          max_distance: o.maxDistance,
          stop_disruptions: o.includeDisruptions,
        },
        s.StopsByDistanceResponseSchema,
        o.signal,
      ),
    /** `/v3/stops/route/{route_id}/route_type/{route_type}` */
    onRoute: (
      o: {
        routeId: RouteId;
        routeType: RouteType;
        directionId?: DirectionId;
        includeDisruptions?: boolean;
        includeGeopath?: boolean;
        geopathAt?: Date;
        includeAdvertisedInterchange?: boolean;
      } & CallOptions,
    ) =>
      this.http.get(
        `/v3/stops/route/${o.routeId}/route_type/${o.routeType}`,
        {
          direction_id: o.directionId,
          stop_disruptions: o.includeDisruptions,
          include_geopath: o.includeGeopath,
          geopath_utc: o.geopathAt,
          include_advertised_interchange: o.includeAdvertisedInterchange,
        },
        s.StopsOnRouteResponseSchema,
        o.signal,
      ),
    /** `/v3/stops/{stop_id}/route_type/{route_type}` */
    get: (o: { stopId: StopId; routeType: RouteType; include?: StopDetail[]; gtfs?: boolean } & CallOptions) => {
      const include = new Set(o.include ?? []);
      const flag = (detail: StopDetail) => (include.has(detail) ? true : undefined);
      return this.http.get(
        `/v3/stops/${o.stopId}/route_type/${o.routeType}`,
        {
          stop_location: flag("location"),
          stop_amenities: flag("amenities"),
          stop_accessibility: flag("accessibility"),
          stop_contact: flag("contact"),
          stop_ticket: flag("ticket"),
          stop_staffing: flag("staffing"),
          stop_disruptions: flag("disruptions"),
          gtfs: o.gtfs,
        },
        s.StopResponseSchema,
        o.signal,
      );
    },
  };

  readonly directions = {
    /** `/v3/directions/route/{route_id}` */
    forRoute: (o: { routeId: RouteId } & CallOptions) =>
      this.http.get(`/v3/directions/route/${o.routeId}`, {}, s.DirectionsResponseSchema, o.signal),
    /** `/v3/directions/{direction_id}`, or `…/route_type/{route_type}` when `routeType` is set. */
    get: (o: { directionId: DirectionId; routeType?: RouteType } & CallOptions) =>
      this.http.get(
        o.routeType === undefined
          ? `/v3/directions/${o.directionId}`
          : `/v3/directions/${o.directionId}/route_type/${o.routeType}`,
        {},
        s.DirectionsResponseSchema,
        o.signal,
      ),
  };

  readonly disruptions = {
    /** `/v3/disruptions` */
    list: (o: { routeTypes?: RouteType[]; modes?: number[]; status?: DisruptionStatus } & CallOptions = {}) =>
      this.http.get(
        "/v3/disruptions",
        { route_types: o.routeTypes, disruption_modes: o.modes, disruption_status: status(o.status) },
        s.DisruptionsResponseSchema,
        o.signal,
      ),
    /** `/v3/disruptions/route/{route_id}`, or `…/stop/{stop_id}` when `stopId` is set. */
    forRoute: (o: { routeId: RouteId; stopId?: StopId; status?: DisruptionStatus } & CallOptions) =>
      this.http.get(
        o.stopId === undefined
          ? `/v3/disruptions/route/${o.routeId}`
          : `/v3/disruptions/route/${o.routeId}/stop/${o.stopId}`,
        { disruption_status: status(o.status) },
        s.DisruptionsResponseSchema,
        o.signal,
      ),
    /** `/v3/disruptions/stop/{stop_id}` */
    forStop: (o: { stopId: StopId; status?: DisruptionStatus } & CallOptions) =>
      this.http.get(
        `/v3/disruptions/stop/${o.stopId}`,
        { disruption_status: status(o.status) },
        s.DisruptionsResponseSchema,
        o.signal,
      ),
    /** `/v3/disruptions/{disruption_id}` */
    get: (o: { disruptionId: DisruptionId } & CallOptions) =>
      this.http.get(`/v3/disruptions/${o.disruptionId}`, {}, s.DisruptionResponseSchema, o.signal),
    /** `/v3/disruptions/modes` */
    modes: (o: CallOptions = {}) => this.http.get("/v3/disruptions/modes", {}, s.DisruptionModesResponseSchema, o.signal),
  };

  readonly runs = {
    /** `/v3/runs/route/{route_id}`, or `…/route_type/{route_type}` when `routeType` is set. */
    forRoute: (
      o: {
        routeId: RouteId;
        routeType?: RouteType;
        expand?: RunExpand[];
        from?: Date;
        includeAdvertisedInterchange?: boolean;
      } & CallOptions,
    ) =>
      this.http.get(
        o.routeType === undefined
          ? `/v3/runs/route/${o.routeId}`
          : `/v3/runs/route/${o.routeId}/route_type/${o.routeType}`,
        {
          expand: o.expand?.map((e) => RUN_EXPAND_CODES[e]),
          date_utc: o.from,
          include_advertised_interchange: o.includeAdvertisedInterchange,
        },
        s.RunsResponseSchema,
        o.signal,
      ),
    /**
     * `/v3/runs/{run_ref}`, or `…/route_type/{route_type}` when `routeType` is
     * set. Both return a `runs` array. PTV answers 400 for some Metro run refs
     * combined with route type 0; leave `routeType` out to avoid that.
     */
    get: (
      o: {
        runRef: RunRef;
        routeType?: RouteType;
        expand?: RunExpand[];
        from?: Date;
        includeGeopath?: boolean;
        /** Not accepted together with `routeType`. */
        includeAdvertisedInterchange?: boolean;
      } & CallOptions,
    ) => {
      const base = `/v3/runs/${encodeURIComponent(o.runRef)}`;
      if (o.routeType !== undefined && o.includeAdvertisedInterchange !== undefined) {
        throw new PTVError({
          kind: "config",
          endpoint: base,
          detail: "includeAdvertisedInterchange cannot be combined with routeType",
        });
      }
      return this.http.get(
        o.routeType === undefined ? base : `${base}/route_type/${o.routeType}`,
        {
          expand: o.expand?.map((e) => RUN_EXPAND_CODES[e]),
          date_utc: o.from,
          include_geopath: o.includeGeopath,
          include_advertised_interchange: o.includeAdvertisedInterchange,
        },
        s.RunsResponseSchema,
        o.signal,
      );
    },
  };

  readonly patterns = {
    /** `/v3/pattern/run/{run_ref}/route_type/{route_type}` */
    get: async (
      o: {
        runRef: RunRef;
        routeType: RouteType;
        expand?: Expand[];
        stopId?: StopId;
        from?: Date;
        includeSkippedStops?: boolean;
        includeGeopath?: boolean;
        includeAdvertisedInterchange?: boolean;
      } & CallOptions,
    ): Promise<PatternResult> => {
      const response = await this.http.get(
        `/v3/pattern/run/${encodeURIComponent(o.runRef)}/route_type/${o.routeType}`,
        {
          expand: o.expand?.map((e) => EXPAND_CODES[e]),
          stop_id: o.stopId,
          date_utc: o.from,
          include_skipped_stops: o.includeSkippedStops,
          include_geopath: o.includeGeopath,
          include_advertised_interchange: o.includeAdvertisedInterchange,
        },
        s.StoppingPatternSchema,
        o.signal,
      );
      const byId = Object.fromEntries((response.disruptions ?? []).map((d) => [String(d.disruption_id), d]));
      return { ...response, items: joinDepartures(response, byId) };
    },
  };

  readonly outlets = {
    /** `/v3/outlets`. PTV ignores `maxResults` here and returns every outlet. */
    list: (o: { maxResults?: number } & CallOptions = {}) =>
      this.http.get("/v3/outlets", { max_results: o.maxResults }, s.OutletResponseSchema, o.signal),
    /** `/v3/outlets/location/{latitude},{longitude}` */
    near: (o: { lat: number; lon: number; maxDistance?: number; maxResults?: number } & CallOptions) =>
      this.http.get(
        `/v3/outlets/location/${o.lat},${o.lon}`,
        { max_distance: o.maxDistance, max_results: o.maxResults },
        s.OutletGeolocationResponseSchema,
        o.signal,
      ),
  };

  readonly fares = {
    /** `/v3/fare_estimate/min_zone/{minZone}/max_zone/{maxZone}` */
    estimate: (
      o: {
        minZone: number;
        maxZone: number;
        touchOn?: Date;
        touchOff?: Date;
        freeTramZone?: boolean;
        overlapZone?: boolean;
        routeTypes?: RouteType[];
      } & CallOptions,
    ) =>
      this.http.get(
        `/v3/fare_estimate/min_zone/${o.minZone}/max_zone/${o.maxZone}`,
        {
          journey_touch_on_utc: fareTime(o.touchOn),
          journey_touch_off_utc: fareTime(o.touchOff),
          is_journey_in_free_tram_zone: o.freeTramZone,
          is_journey_in_overlap_zone: o.overlapZone,
          travelled_route_types: o.routeTypes,
        },
        s.FareEstimateResponseSchema,
        o.signal,
      ),
  };
}

function status(value: DisruptionStatus | undefined): number | undefined {
  return value === undefined ? undefined : DISRUPTION_STATUS_CODES[value];
}

/** Swagger asks for `yyyy-M-d H:m` in UTC. */
function fareTime(date: Date | undefined): string | undefined {
  if (!date) return undefined;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}-${date.getUTCMonth() + 1}-${date.getUTCDate()} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

interface Expanded {
  runs?: Record<string, s.Run> | null;
  routes?: Record<string, s.RouteWithStatus> | null;
  stops?: Record<string, s.StopModel | s.StoppingPatternStop> | null;
  directions?: Record<string, s.Direction> | null;
}

function joinDepartures<D extends s.Departure | s.PatternDeparture>(
  response: Expanded & { departures: D[] },
  disruptions: Record<string, s.Disruption>,
): DepartureItem<D>[] {
  return response.departures.map((d) => {
    const at = d.estimated_departure_utc ?? d.scheduled_departure_utc;
    return {
      ...d,
      when: at ? new Date(at) : undefined,
      run: response.runs?.[d.run_ref],
      route: response.routes?.[String(d.route_id)],
      stop: response.stops?.[String(d.stop_id)],
      direction: response.directions?.[String(d.direction_id)],
      disruptions: (d.disruption_ids ?? []).map((id) => disruptions[String(id)]).filter((x): x is s.Disruption => !!x),
    };
  });
}
