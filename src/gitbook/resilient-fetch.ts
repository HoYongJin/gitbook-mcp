import type { Logger } from "../logger.js";

/**
 * A `fetch`-shaped wrapper that adds per-attempt timeouts and bounded retries
 * with backoff. Injected into the @gitbook/api client via its `serviceBinding`,
 * so every one of the client's ~200 methods gets resilience for free.
 *
 * Retry policy (grounded in GitBook's documented behavior):
 *   - Retry ONLY on HTTP 429 and 5xx, and on transport/timeout errors.
 *   - Never retry other 4xx (they are deterministic client errors).
 *   - On 429, honor `Retry-After` (seconds or HTTP-date) and, failing that,
 *     `X-RateLimit-Reset` (UTC epoch seconds). If the server asks us to wait
 *     longer than `maxHeaderDelayMs`, stop retrying and return the 429 to the
 *     caller (better than hanging a tool call or hammering the limit).
 *   - Otherwise exponential backoff with FULL jitter: random(0, min(cap, base*2^n)).
 *   - Respect a caller-supplied AbortSignal (do not retry a caller abort, and
 *     short-circuit if the caller aborts during a backoff sleep).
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
  /** Max server-directed (Retry-After/Reset) wait we will honor (default 60000). */
  maxHeaderDelayMs?: number;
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

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The operation was aborted", "AbortError");
}

export function createResilientFetch(opts: ResilientFetchOptions): typeof fetch {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleepImpl ?? defaultSleep;
  const random = opts.randomImpl ?? Math.random;
  const nowMs = opts.nowMsImpl ?? Date.now;
  const base = opts.baseDelayMs ?? 500;
  const cap = opts.maxDelayMs ?? 30_000;
  const maxHeaderDelayMs = opts.maxHeaderDelayMs ?? 60_000;
  const { maxRetries, timeoutMs, logger } = opts;

  const backoff = (attempt: number): number => random() * Math.min(cap, base * 2 ** attempt);

  /** Delay for a retryable response, or `null` to stop retrying and return it. */
  const responseDelay = (res: Response, attempt: number): number | null => {
    if (res.status !== 429) return backoff(attempt);
    const headerDelay =
      parseRetryAfter(res.headers.get("retry-after"), nowMs()) ??
      parseRateLimitReset(res.headers.get("x-ratelimit-reset"), nowMs());
    if (headerDelay === undefined) return backoff(attempt);
    // Honor the server directive, but not beyond what a tool call can wait for.
    return headerDelay > maxHeaderDelayMs ? null : headerDelay;
  };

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

      // Only the fetch itself is inside the try — a later sleep() rejection must
      // NOT be misclassified as a retryable transport error.
      let res: Response | undefined;
      let caught: unknown;
      try {
        res = await fetchImpl(input, { ...init, signal });
      } catch (err) {
        caught = err;
      } finally {
        clearTimeout(timer);
      }

      if (res) {
        if (!RETRYABLE_STATUS(res.status) || attempt >= maxRetries) return res;
        const delay = responseDelay(res, attempt);
        if (delay === null) return res; // server wants longer than we'll wait
        logger?.warn("gitbook request retrying", {
          status: res.status,
          attempt: attempt + 1,
          maxRetries,
          delayMs: Math.round(delay),
        });
        await res.body?.cancel().catch(() => {}); // free the connection
        await sleep(delay);
        if (callerSignal?.aborted) throw abortError(callerSignal);
        continue;
      }

      // Transport/timeout error.
      if (callerSignal?.aborted) throw caught; // caller abort — never retry
      if (attempt >= maxRetries) throw caught;
      const delay = backoff(attempt);
      logger?.warn("gitbook request error, retrying", {
        attempt: attempt + 1,
        maxRetries,
        delayMs: Math.round(delay),
        reason: caught instanceof Error && caught.name === "AbortError" ? "timeout" : "network",
      });
      await sleep(delay);
      if (callerSignal?.aborted) throw abortError(callerSignal);
    }
  };

  return resilientFetch as typeof fetch;
}
