import { createHmac } from "node:crypto";
import type { z } from "zod";
import { PTVError, scrub, type PTVErrorKind, type SchemaIssue } from "../errors.js";
import { ID_FIELDS } from "../ids.js";
import type { Limiter } from "./limiter.js";

export type QueryValue = string | number | boolean | Date | readonly (string | number)[] | undefined | null;
export type Query = Record<string, QueryValue>;

export interface RetryOptions {
  /** Total attempts including the first. Default 3. */
  attempts?: number;
  /** Cap on the backoff between attempts when PTV sends no Retry-After. Default 30 s. */
  maxDelayMs?: number;
}

export interface SchemaDriftIssue {
  endpoint: string;
  /** Field path with array indexes and map keys replaced by `[]` and `{}`. */
  field: string;
  message: string;
}

export interface TransportOptions {
  devId: string;
  apiKey: string;
  baseUrl: string;
  fetch: typeof globalThis.fetch;
  timeoutMs: number;
  retry: Required<RetryOptions> | false;
  limiter: Limiter;
  onSchemaDrift?: (issue: SchemaDriftIssue) => void;
}

const MAX_RETRY_AFTER_MS = 5 * 60_000;

interface Shared {
  promise: Promise<unknown>;
  controller: AbortController;
  users: number;
}

export class Transport {
  private readonly inflight = new Map<string, Shared>();
  private readonly reportedDrift = new Set<string>();

  constructor(private readonly options: TransportOptions) {}

  /** Signed GET of `path`, validated against `schema`. */
  async get<S extends z.ZodTypeAny>(path: string, query: Query, schema: S, signal?: AbortSignal): Promise<z.output<S>> {
    const url = this.signedUrl(path, query);
    const body = await this.shared(url, path, signal);
    return this.validate(path, structuredClone(body), schema);
  }

  private signedUrl(path: string, query: Query): string {
    const parts: string[] = [];
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      const values = Array.isArray(value) ? value : [value];
      for (const v of values) {
        const text = v instanceof Date ? v.toISOString() : String(v);
        parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(text)}`);
      }
    }
    parts.push(`devid=${encodeURIComponent(this.options.devId)}`);
    const signed = `${path}?${parts.join("&")}`;
    const signature = createHmac("sha1", this.options.apiKey).update(signed).digest("hex").toUpperCase();
    return `${this.options.baseUrl}${signed}&signature=${signature}`;
  }

  /** Identical in-flight requests share one fetch; each caller can abort on its own. */
  private shared(url: string, endpoint: string, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) return Promise.reject(this.error("aborted", endpoint));
    let shared = this.inflight.get(url);
    if (!shared) {
      const controller = new AbortController();
      const entry: Shared = { controller, users: 0, promise: Promise.resolve() };
      entry.promise = this.withRetry(url, endpoint, controller.signal).finally(() => {
        if (this.inflight.get(url) === entry) this.inflight.delete(url);
      });
      this.inflight.set(url, entry);
      shared = entry;
    }
    const entry = shared;
    entry.users++;
    return new Promise((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        entry.users--;
        if (entry.users === 0) {
          this.inflight.delete(url);
          entry.controller.abort();
        }
        reject(this.error("aborted", endpoint));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      entry.promise.then(
        (value) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error: unknown) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  }

  private async withRetry(url: string, endpoint: string, signal: AbortSignal): Promise<unknown> {
    const retry = this.options.retry;
    const maxAttempts = retry ? Math.max(1, retry.attempts) : 1;
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.options.limiter
          .schedule(() => this.attempt(url, endpoint, signal), signal)
          .catch((error: unknown) => {
            throw error instanceof PTVError ? error : this.error("aborted", endpoint);
          });
      } catch (error) {
        const failure = error as PTVError;
        failure.attempts = attempt;
        if (!retry || attempt >= maxAttempts || signal.aborted || !isRetryable(failure)) throw failure;
        const delay = failure.retryAfterMs ?? Math.random() * Math.min(retry.maxDelayMs, 500 * 2 ** (attempt - 1));
        if (failure.kind === "rate_limited") {
          // The whole queue waits, not just this request.
          this.options.limiter.pause(delay);
        } else {
          await sleep(delay, signal).catch(() => {
            throw this.error("aborted", endpoint);
          });
        }
      }
    }
  }

  /** One HTTP attempt. Its timeout starts here, after the queue has released it. */
  private async attempt(url: string, endpoint: string, signal: AbortSignal): Promise<unknown> {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.options.timeoutMs);
    let response: Response;
    let text: string;
    try {
      response = await this.options.fetch(url, { signal: controller.signal, headers: { accept: "application/json" } });
      text = await response.text();
    } catch (error) {
      if (timedOut) return Promise.reject(this.error("timeout", endpoint, { detail: `no response within ${this.options.timeoutMs} ms` }));
      if (signal.aborted) return Promise.reject(this.error("aborted", endpoint));
      const detail = error instanceof Error ? error.message : String(error);
      return Promise.reject(this.error("network", endpoint, { detail }));
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    if (!response.ok) {
      const message = typeof (body as { message?: unknown })?.message === "string" ? (body as { message: string }).message : undefined;
      throw this.error(kindForStatus(response.status), endpoint, {
        status: response.status,
        apiMessage: message,
        retryAfterMs: parseRetryAfter(response.headers.get("retry-after")),
      });
    }
    if (body === undefined) {
      throw this.error("invalid_response", endpoint, {
        status: response.status,
        detail: `expected JSON, got ${response.headers.get("content-type") ?? "no content type"}`,
      });
    }
    return body;
  }

  private validate<S extends z.ZodTypeAny>(endpoint: string, body: unknown, schema: S): z.output<S> {
    const result = schema.safeParse(body);
    if (result.success) return result.data;
    const issues: SchemaIssue[] = result.error.issues.map((issue) => ({ path: issue.path, message: issue.message }));
    const fatal = issues.filter(isFatal);
    if (fatal.length > 0) throw this.error("invalid_response", endpoint, { issues: fatal, detail: describe(fatal[0]!) });
    for (const issue of issues) {
      const field = fieldPath(issue.path);
      const key = `${endpoint} ${field}`;
      if (this.reportedDrift.has(key)) continue;
      this.reportedDrift.add(key);
      this.options.onSchemaDrift?.({ endpoint, field, message: issue.message });
    }
    return body as z.output<S>;
  }

  private error(kind: PTVErrorKind, endpoint: string, init: Partial<Omit<ConstructorParameters<typeof PTVError>[0], "kind" | "endpoint">> = {}): PTVError {
    const devId = this.options.devId;
    return new PTVError({
      ...init,
      kind,
      endpoint,
      apiMessage: init.apiMessage === undefined ? undefined : scrub(init.apiMessage, devId),
      detail: init.detail === undefined ? undefined : scrub(init.detail, devId),
    });
  }
}

function kindForStatus(status: number): PTVErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "server";
  return "bad_request";
}

function isRetryable(error: PTVError): boolean {
  if (error.kind === "rate_limited" || error.kind === "network") return true;
  return error.kind === "server" && (error.status === 502 || error.status === 503 || error.status === 504);
}

function parseRetryAfter(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const seconds = Number(raw);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(raw) - Date.now();
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  return Math.min(ms, MAX_RETRY_AFTER_MS);
}

/** A missing top-level collection or a wrong ID makes the response unusable. */
function isFatal(issue: SchemaIssue): boolean {
  if (issue.path.length <= 1) return true;
  const lastKey = [...issue.path].reverse().find((part) => typeof part === "string");
  return typeof lastKey === "string" && ID_FIELDS.has(lastKey);
}

function fieldPath(path: (string | number)[]): string {
  return path.map((part) => (typeof part === "number" ? "[]" : /^\d+$/.test(part) ? "{}" : part)).join(".");
}

function describe(issue: SchemaIssue): string {
  return `${fieldPath(issue.path) || "body"}: ${issue.message}`;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
