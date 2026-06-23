import { describe, it, expect, vi } from "vitest";
import { createResilientFetch } from "../src/gitbook/resilient-fetch.js";

function resp(status: number, headers?: Record<string, string>): Response {
  return new Response(null, { status, headers });
}

/** Build a resilient fetch with deterministic seams (no real timers/randomness). */
function build(
  fetchImpl: typeof fetch,
  opts: Partial<Parameters<typeof createResilientFetch>[0]> = {},
) {
  const sleep = vi.fn(async () => {});
  const f = createResilientFetch({
    timeoutMs: 30_000,
    maxRetries: 5,
    fetchImpl,
    sleepImpl: sleep,
    randomImpl: () => 0.5,
    nowMsImpl: () => 1_000_000,
    ...opts,
  });
  return { f, sleep };
}

describe("createResilientFetch", () => {
  it("returns immediately on success (single call)", async () => {
    const fetchImpl = vi.fn(async () => resp(200));
    const { f, sleep } = build(fetchImpl as unknown as typeof fetch);
    const r = await f("https://x/");
    expect(r.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("retries on 5xx then succeeds", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(resp(500)).mockResolvedValueOnce(resp(200));
    const { f, sleep } = build(fetchImpl as unknown as typeof fetch);
    const r = await f("https://x/");
    expect(r.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(250); // 0.5 * min(30000, 500*2^0)
  });

  it("does NOT retry on 4xx (deterministic client error)", async () => {
    const fetchImpl = vi.fn(async () => resp(400));
    const { f, sleep } = build(fetchImpl as unknown as typeof fetch);
    const r = await f("https://x/");
    expect(r.status).toBe(400);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  // Idempotency: a 5xx/timeout may arrive after a non-idempotent write already
  // applied, so POST/PATCH must NOT be replayed on those (only on 429, which is
  // rejected before processing). Reads (GET, the default) keep retrying.
  it("does NOT retry a non-idempotent POST on 5xx (avoids duplicate writes)", async () => {
    const fetchImpl = vi.fn(async () => resp(500));
    const { f, sleep } = build(fetchImpl as unknown as typeof fetch);
    const r = await f("https://x/", { method: "POST" });
    expect(r.status).toBe(500);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("does NOT retry a non-idempotent POST on a transport/timeout error", async () => {
    const abort = Object.assign(new Error("timeout"), { name: "AbortError" });
    const fetchImpl = vi.fn().mockRejectedValue(abort);
    const { f, sleep } = build(fetchImpl as unknown as typeof fetch);
    await expect(f("https://x/", { method: "POST" })).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("DOES retry a POST on 429 (rate-limited, not yet processed)", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(resp(429, { "retry-after": "1" }))
      .mockResolvedValueOnce(resp(200));
    const { f, sleep } = build(fetchImpl as unknown as typeof fetch);
    const r = await f("https://x/", { method: "POST" });
    expect(r.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(1000);
  });

  it("honors Retry-After on a 503 for an idempotent GET (not just 429)", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(resp(503, { "retry-after": "2" }))
      .mockResolvedValueOnce(resp(200));
    const { f, sleep } = build(fetchImpl as unknown as typeof fetch);
    const r = await f("https://x/");
    expect(r.status).toBe(200);
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it("honors Retry-After (seconds) on 429", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(resp(429, { "retry-after": "2" }))
      .mockResolvedValueOnce(resp(200));
    const { f, sleep } = build(fetchImpl as unknown as typeof fetch);
    await f("https://x/");
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it("honors X-RateLimit-Reset (epoch seconds) on 429", async () => {
    // now = 1_000_000 ms = 1000s; reset at 1005s ⇒ 5000ms wait.
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(resp(429, { "x-ratelimit-reset": "1005" }))
      .mockResolvedValueOnce(resp(200));
    const { f, sleep } = build(fetchImpl as unknown as typeof fetch);
    await f("https://x/");
    expect(sleep).toHaveBeenCalledWith(5000);
  });

  it("honors a large-but-bounded Retry-After (above the backoff cap, below maxHeaderDelayMs)", async () => {
    // Retry-After: 45s = 45000ms — far above the 30s backoff cap, but the SERVER
    // directive must be honored verbatim (regression: it was clamped to 30000).
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(resp(429, { "retry-after": "45" }))
      .mockResolvedValueOnce(resp(200));
    const { f, sleep } = build(fetchImpl as unknown as typeof fetch);
    await f("https://x/");
    expect(sleep).toHaveBeenCalledWith(45000);
  });

  it("gives up (returns the 429) when the server window exceeds maxHeaderDelayMs", async () => {
    // Retry-After: 3600s ⇒ 3_600_000ms > 60_000ms default ⇒ do not wait/retry.
    const fetchImpl = vi.fn(async () => resp(429, { "retry-after": "3600" }));
    const { f, sleep } = build(fetchImpl as unknown as typeof fetch);
    const r = await f("https://x/");
    expect(r.status).toBe(429);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("gives up after maxRetries on persistent 5xx and returns the last response", async () => {
    const fetchImpl = vi.fn(async () => resp(503));
    const { f, sleep } = build(fetchImpl as unknown as typeof fetch, { maxRetries: 2 });
    const r = await f("https://x/");
    expect(r.status).toBe(503);
    expect(fetchImpl).toHaveBeenCalledTimes(3); // initial + 2 retries
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("retries transport/timeout errors then succeeds", async () => {
    const abort = Object.assign(new Error("timeout"), { name: "AbortError" });
    const fetchImpl = vi.fn().mockRejectedValueOnce(abort).mockResolvedValueOnce(resp(200));
    const { f } = build(fetchImpl as unknown as typeof fetch);
    const r = await f("https://x/");
    expect(r.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("does NOT retry when the caller aborts", async () => {
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    const fetchImpl = vi.fn().mockRejectedValue(abort);
    const { f, sleep } = build(fetchImpl as unknown as typeof fetch);
    await expect(f("https://x/", { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("throws after exhausting retries on persistent transport error", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    const { f } = build(fetchImpl as unknown as typeof fetch, { maxRetries: 1 });
    await expect(f("https://x/")).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  // Regression: with a concurrency limiter, a request that waits in the queue
  // must NOT burn its per-attempt timeout budget while queued — the timeout
  // should only start once the request actually reaches the network.
  it("does not consume the timeout budget while queued behind a busy slot", async () => {
    let call = 0;
    const secondSignalAbortedAtStart: boolean[] = [];
    const fetchImpl = vi.fn(async (_input: unknown, init?: { signal?: AbortSignal }) => {
      call++;
      if (call === 1) {
        // First request holds the only slot well past the 50ms timeout window.
        await new Promise((r) => setTimeout(r, 150));
        return resp(200);
      }
      // Second (queued) request: record whether its signal was already aborted
      // by the time it actually starts fetching.
      secondSignalAbortedAtStart.push(init?.signal?.aborted ?? false);
      return resp(200);
    });
    const f = createResilientFetch({
      timeoutMs: 50,
      maxRetries: 0,
      maxConcurrency: 1,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const [r1, r2] = await Promise.all([f("https://x/a"), f("https://x/b")]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(secondSignalAbortedAtStart).toEqual([false]); // not pre-aborted by the queue wait
  });
});
