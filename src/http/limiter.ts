export interface LimiterOptions {
  /** Requests in flight at once. Default 2. */
  concurrency?: number;
  /** Minimum time between two request starts. Default 200 ms. */
  minIntervalMs?: number;
}

/** Spaces request starts. Pass one to several clients to share it. */
export interface Limiter {
  schedule<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T>;
  /** Holds every queued request until `ms` from now, as after a 429. */
  pause(ms: number): void;
}

interface Waiter {
  start(): void;
}

export function createLimiter(options: LimiterOptions = {}): Limiter {
  const concurrency = Math.max(1, options.concurrency ?? 2);
  const minInterval = Math.max(0, options.minIntervalMs ?? 200);
  const queue: Waiter[] = [];
  let active = 0;
  let nextStart = 0;
  let pausedUntil = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function pump() {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    while (queue.length > 0 && active < concurrency) {
      const now = Date.now();
      const at = Math.max(nextStart, pausedUntil);
      if (at > now) {
        timer = setTimeout(pump, at - now);
        return;
      }
      // The slot is taken before the task runs, so concurrent callers cannot
      // all read the same "last start" time.
      nextStart = now + minInterval;
      queue.shift()!.start();
    }
  }

  return {
    schedule<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason);
        const onAbort = () => {
          const index = queue.indexOf(waiter);
          if (index >= 0) queue.splice(index, 1);
          reject(signal!.reason);
        };
        const waiter: Waiter = {
          start() {
            signal?.removeEventListener("abort", onAbort);
            active++;
            task()
              .then(resolve, reject)
              .finally(() => {
                active--;
                pump();
              });
          },
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        queue.push(waiter);
        pump();
      });
    },
    pause(ms: number) {
      pausedUntil = Math.max(pausedUntil, Date.now() + ms);
      pump();
    },
  };
}
