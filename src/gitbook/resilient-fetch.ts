import type { Logger } from "../logger.js";
import { createLimiter, type Limiter } from "../limiter.js";
import { metrics } from "../metrics.js";

/**
 * A `fetch`-shaped wrapper that adds per-attempt timeouts and bounded retries
 * with backoff. Injected into the @gitbook/api client via its `serviceBinding`,
 * so every one of the client's ~200 methods gets resilience for free.
 *
 * Retry policy (grounded in GitBook's documented behavior):
 *   - Retry ONLY on HTTP 429 and 5xx, and on transport/timeout errors.
 *   - Never retry other 4xx (they are deterministic client errors).
 *   - IDEMPOTENCY: a 5xx or transport/timeout may arrive AFTER the server already
 *     applied the request, so retrying a non-idempotent write would duplicate the
 *     side effect (a second change request, comment, or import run). We therefore
 *     retry 5xx/transport errors ONLY for idempotent methods (GET/HEAD/PUT/…).
 *     429 is the exception: it means the request was rejected by rate limiting
 *     BEFORE processing, so it is safe to retry for any method (including POST).
 *   - On a retryable response, honor `Retry-After` (seconds or HTTP-date) and,
 *     failing that, `X-RateLimit-Reset` (UTC epoch seconds) — for 503s during
 *     maintenance as well as 429s. If the server asks us to wait longer than
 *     `maxHeaderDelayMs`, stop retrying and return the response to the caller
 *     (better than hanging a tool call or hammering the limit).
 *   - Otherwise exponential backoff with FULL jitter: random(0, min(cap, base*2^n)).
 *   - Respect a caller-supplied AbortSignal (do not retry a caller abort, and
 *     short-circuit if the caller aborts during a backoff sleep).
 */

export interface ResilientFetchOptions {
  timeoutMs: number;
  maxRetries: number;
  /** Cap concurrent in-flight requests (undefined = unbounded). */
  maxConcurrency?: number;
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

/**
 * Safe/idempotent methods per RFC 9110 — retrying them on a 5xx/transport error
 * cannot duplicate a side effect. POST/PATCH are excluded: their 5xx/timeout
 * retries are suppressed so a write that may have landed is not replayed.
 */
const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE"]);

function isIdempotentMethod(init: Parameters<typeof fetch>[1]): boolean {
  const method = (init?.method ?? "GET").toUpperCase();
  return IDEMPOTENT_METHODS.has(method);
}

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
  // Bound concurrent in-flight requests so a fanned-out caller cannot exhaust
  // GitBook's rate limit in one burst. A slot is held from request initiation
  // until the response HEADERS arrive (not full body transfer — @gitbook/api
  // reads the body downstream), and is released across backoff sleeps so retries
  // don't starve the pool. Adequate for GitBook's small JSON responses.
  const limiter: Limiter | undefined = opts.maxConcurrency
    ? createLimiter(opts.maxConcurrency)
    : undefined;

  const backoff = (attempt: number): number => random() * Math.min(cap, base * 2 ** attempt);

  /** Delay for a retryable response, or `null` to stop retrying and return it. */
  const responseDelay = (res: Response, attempt: number): number | null => {
    // Honor an explicit server directive on ANY retryable status — a 503 during
    // maintenance/overload commonly carries Retry-After too, not just a 429.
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
    const idempotent = isIdempotentMethod(init);

    for (let attempt = 0; ; attempt++) {
      // The per-attempt timeout is armed INSIDE doFetch — i.e. only once the
      // limiter has granted a slot and the request is actually in flight — so a
      // request that waits in the concurrency queue does not burn its timeout
      // budget (which would spuriously abort it before the network call runs).
      const doFetch = async (): Promise<Response> => {
        const timeoutController = new AbortController();
        const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
        const signal = callerSignal
          ? AbortSignal.any([callerSignal, timeoutController.signal])
          : timeoutController.signal;
        try {
          return await fetchImpl(input, { ...init, signal });
        } finally {
          clearTimeout(timer);
        }
      };

      // Only the fetch itself is inside the try — a later sleep() rejection must
      // NOT be misclassified as a retryable transport error.
      let res: Response | undefined;
      let caught: unknown;
      try {
        res = limiter ? await limiter.run(doFetch) : await doFetch();
      } catch (err) {
        caught = err;
      }

      if (res) {
        if (!RETRYABLE_STATUS(res.status) || attempt >= maxRetries) return res;
        // Non-idempotent write: only a 429 is safe to replay (the request was
        // rejected before processing). A 5xx may have applied — return it so the
        // caller sees the failure rather than risking a duplicate side effect.
        if (!idempotent && res.status !== 429) return res;
        const delay = responseDelay(res, attempt);
        if (delay === null) return res; // server wants longer than we'll wait
        if (res.status === 429) metrics.inc("gitbook_rate_limited_total");
        metrics.inc("gitbook_fetch_retries_total", {
          reason: res.status === 429 ? "rate_limit" : "server",
        });
        logger?.warn("gitbook request retrying", {
          status: res.status,
          attempt: attempt + 1,
          maxRetries,
          delayMs: Math.round(delay),
        });
        await res.body?.cancel().catch(() => {}); // free the connection
        if (callerSignal?.aborted) throw abortError(callerSignal); // pre-sleep guard
        await sleep(delay);
        if (callerSignal?.aborted) throw abortError(callerSignal);
        continue;
      }

      // Transport/timeout error.
      if (callerSignal?.aborted) throw caught; // caller abort — never retry
      // A non-idempotent write that errored may still have reached GitBook (a
      // timed-out POST can land server-side); do not replay it.
      if (!idempotent) throw caught;
      if (attempt >= maxRetries) throw caught;
      const delay = backoff(attempt);
      const reason =
        caught instanceof Error && caught.name === "AbortError" ? "timeout" : "network";
      metrics.inc("gitbook_fetch_retries_total", { reason });
      logger?.warn("gitbook request error, retrying", {
        attempt: attempt + 1,
        maxRetries,
        delayMs: Math.round(delay),
        reason,
      });
      await sleep(delay);
      if (callerSignal?.aborted) throw abortError(callerSignal);
    }
  };

  return resilientFetch as typeof fetch;
}
