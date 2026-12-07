export type PTVErrorKind =
  | "config"
  | "auth"
  | "bad_request"
  | "not_found"
  | "rate_limited"
  | "server"
  | "timeout"
  | "network"
  | "aborted"
  | "invalid_response";

export interface SchemaIssue {
  path: (string | number)[];
  message: string;
}

export interface PTVErrorInit {
  kind: PTVErrorKind;
  endpoint: string;
  status?: number;
  apiMessage?: string;
  detail?: string;
  retryAfterMs?: number;
  attempts?: number;
  issues?: SchemaIssue[];
}

/**
 * Every failure from the client. `endpoint` is the request path without its
 * query, and no field ever holds the developer ID, the key or a signed URL.
 */
export class PTVError extends Error {
  readonly kind: PTVErrorKind;
  readonly endpoint: string;
  readonly status?: number;
  /** PTV's own `message`, with the developer ID and signature removed. */
  readonly apiMessage?: string;
  readonly retryAfterMs?: number;
  attempts: number;
  readonly issues?: SchemaIssue[];

  constructor(init: PTVErrorInit) {
    const status = init.status ? ` ${init.status}` : "";
    const reason = init.apiMessage ?? init.detail;
    super(`PTV ${init.kind}${status} on ${init.endpoint}${reason ? `: ${reason}` : ""}`);
    this.name = "PTVError";
    this.kind = init.kind;
    this.endpoint = init.endpoint;
    this.status = init.status;
    this.apiMessage = init.apiMessage;
    this.retryAfterMs = init.retryAfterMs;
    this.attempts = init.attempts ?? 1;
    this.issues = init.issues;
  }
}

export function isPTVError(error: unknown): error is PTVError {
  return error instanceof PTVError;
}

/** Removes the developer ID and any devid/signature query values from text. */
export function scrub(text: string, devId: string): string {
  let out = text.replace(/\b(devid|signature)=[^&\s"']*/gi, "$1=[redacted]");
  if (devId) {
    const escaped = devId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(?<![\\w])${escaped}(?![\\w])`, "g"), "[devid]");
  }
  return out;
}
