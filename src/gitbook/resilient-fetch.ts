import type { Logger } from "../logger.js";

/**
 * A `fetch`-shaped wrapper that adds per-attempt timeouts and bounded retries
 * with backoff. Injected into the @gitbook/api client via its `customFetch`
 * option, so every one of the client's ~200 methods gets resilience for free.
 *
 * Retry policy (grounded in GitBook's documented behavior):
 *   - Retry ONLY on HTTP 429 and 5xx, and on transport/timeout errors.
 *   - Never retry other 4xx (they are deterministic client errors).
 *   - On 429, honor `Retry-After` (seconds or HTTP-date) and, failing that,
 *     `X-RateLimit-Reset` (UTC epoch seconds). Otherwise exponential backoff.
 *   - Exponential backoff with FULL jitter: delay = random(0, min(cap, base*2^n)).
 *   - Respect a caller-supplied AbortSignal (do not retry a caller abort).
 */

export interface ResilientFetchOptions {
  timeoutMs: number;
  maxRetries: number;
  logger?: Logger;
  /** Injectable seams for tests. */
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  randomImpl?: () => number;
  nowMsImpl?: () => number;
  /** Backoff base/cap in ms (defaults: 500 / 30000). */
  baseDelayMs?: number;
  maxDelayMs?: number;
}

const RETRYABLE_STATUS = (status: number): boolean => status === 429 || status >= 500;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Parse Retry-After (delta-seconds or HTTP-date) into ms, or undefined. */
function parseRetryAfter(value: string | null, nowMs: number): number | undefined {
  if (!value) return undefined;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - nowMs);
  return undefined;
}

/** Parse X-RateLimit-Reset (UTC epoch seconds) into ms-until-reset, or undefined. */
function parseRateLimitReset(value: string | null, nowMs: number): number | undefined {
  if (!value) return undefined;
  const epochSecs = Number(value);
  if (!Number.isFinite(epochSecs)) return undefined;
  return Math.max(0, epochSecs * 1000 - nowMs);
}

export function createResilientFetch(opts: ResilientFetchOptions): typeof fetch {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleepImpl ?? defaultSleep;
  const random = opts.randomImpl ?? Math.random;
  const nowMs = opts.nowMsImpl ?? Date.now;
  const base = opts.baseDelayMs ?? 500;
  const cap = opts.maxDelayMs ?? 30_000;
  const { maxRetries, timeoutMs, logger } = opts;

  const backoff = (attempt: number): number => random() * Math.min(cap, base * 2 ** attempt);

  const resilientFetch = async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const callerSignal = init?.signal ?? undefined;

    for (let attempt = 0; ; attempt++) {
      // Per-attempt timeout, combined with any caller-provided signal.
      const timeoutController = new AbortController();
      const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
      const signal = callerSignal
        ? AbortSignal.any([callerSignal, timeoutController.signal])
        : timeoutController.signal;

      try {
        const res = await fetchImpl(input, { ...init, signal });

        if (RETRYABLE_STATUS(res.status) && attempt < maxRetries) {
          const headerDelay =
            res.status === 429
              ? (parseRetryAfter(res.headers.get("retry-after"), nowMs()) ??
                parseRateLimitReset(res.headers.get("x-ratelimit-reset"), nowMs()))
              : undefined;
          const delay = Math.min(cap, headerDelay ?? backoff(attempt));
          logger?.warn("gitbook request retrying", {
            status: res.status,
            attempt: attempt + 1,
            maxRetries,
            delayMs: Math.round(delay),
          });
          // Drain the body so the connection can be reused.
          await res.body?.cancel().catch(() => {});
          await sleep(delay);
          continue;
        }
        return res;
      } catch (err) {
        // A caller-initiated abort must propagate immediately (no retry).
        if (callerSignal?.aborted) throw err;

        const isAbort = err instanceof Error && err.name === "AbortError";
        if (attempt < maxRetries) {
          const delay = backoff(attempt);
          logger?.warn("gitbook request error, retrying", {
            attempt: attempt + 1,
            maxRetries,
            delayMs: Math.round(delay),
            reason: isAbort ? "timeout" : "network",
          });
          await sleep(delay);
          continue;
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    }
  };

  return resilientFetch as typeof fetch;
}
