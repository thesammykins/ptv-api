import { z } from "zod";

/** Timetable API `route_type` codes. */
export const RouteType = { Train: 0, Tram: 1, Bus: 2, VLine: 3, NightBus: 4 } as const;
export type RouteType = (typeof RouteType)[keyof typeof RouteType];

type Brand<T, B extends string> = T & { readonly __brand: B };

/** A Timetable API stop ID. GTFS stop IDs are a different namespace. */
export type StopId = Brand<number, "StopId">;
export type RouteId = Brand<number, "RouteId">;
export type DirectionId = Brand<number, "DirectionId">;
export type DisruptionId = Brand<number, "DisruptionId">;
/** A Timetable API run reference. GTFS trip IDs are a different namespace. */
export type RunRef = Brand<string, "RunRef">;

function integerId<T extends number>(kind: string) {
  return (value: number): T => {
    if (!Number.isInteger(value)) throw new TypeError(`${kind} must be an integer, got ${value}`);
    return value as T;
  };
}

export const stopId = integerId<StopId>("stopId");
export const routeId = integerId<RouteId>("routeId");
export const directionId = integerId<DirectionId>("directionId");
export const disruptionId = integerId<DisruptionId>("disruptionId");
export function runRef(value: string | number): RunRef {
  const ref = String(value).trim();
  if (!ref) throw new TypeError("runRef must not be empty");
  return ref as RunRef;
}

const isInteger = (value: unknown) => typeof value === "number" && Number.isInteger(value);

export const StopIdSchema = z.custom<StopId>(isInteger, "expected an integer stop_id");
export const RouteIdSchema = z.custom<RouteId>(isInteger, "expected an integer route_id");
export const DirectionIdSchema = z.custom<DirectionId>(isInteger, "expected an integer direction_id");
export const DisruptionIdSchema = z.custom<DisruptionId>(isInteger, "expected an integer disruption_id");
export const RunRefSchema = z.custom<RunRef>((value) => typeof value === "string", "expected a string run_ref");
export const RouteTypeSchema = z.custom<RouteType>(isInteger, "expected an integer route_type");

/** Response fields whose wrong type makes a response unusable. */
export const ID_FIELDS: ReadonlySet<string> = new Set([
  "stop_id",
  "final_stop_id",
  "route_id",
  "direction_id",
  "disruption_id",
  "disruption_ids",
  "run_ref",
  "route_type",
]);
