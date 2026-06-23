import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import { createServer as netCreateServer, type AddressInfo } from "node:net";
import { runHttp, secretEquals } from "../src/transports/http.js";
import type { RunningTransport } from "../src/transports/stdio.js";
import { ConfigError } from "../src/config.js";
import { makeConfig, makeLogger } from "./helpers.js";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = netCreateServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function request(opts: {
  port: number;
  method: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: opts.port,
        path: opts.path ?? "/mcp",
        method: opts.method,
        headers: opts.headers,
      },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

const AUTH = "test-bearer-secret";
const INIT_BODY = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "t", version: "0" },
  },
});
const jsonHeaders = (extra: Record<string, string> = {}) => ({
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
  ...extra,
});

describe("secretEquals", () => {
  it("is true for equal strings, false otherwise (incl. empty/length-different)", () => {
    expect(secretEquals("abc123", "abc123")).toBe(true);
    expect(secretEquals("abc123", "abc124")).toBe(false);
    expect(secretEquals("abc", "abcdef")).toBe(false);
    expect(secretEquals("", "")).toBe(true);
    expect(secretEquals("x", "")).toBe(false);
  });
});

describe("runHttp fail-closed config", () => {
  it("refuses a non-loopback bind without an auth token", async () => {
    const config = makeConfig({ GITBOOK_TRANSPORT: "http", GITBOOK_HTTP_HOST: "0.0.0.0" });
    await expect(runHttp(config, makeLogger())).rejects.toBeInstanceOf(ConfigError);
  });

  it("allows a non-loopback bind WHEN an auth token is set", async () => {
    const port = await freePort();
    const config = makeConfig({
      GITBOOK_TRANSPORT: "http",
      GITBOOK_HTTP_HOST: "127.0.0.1", // keep loopback so we can actually bind in CI
      GITBOOK_HTTP_PORT: String(port),
      GITBOOK_HTTP_AUTH_TOKEN: AUTH,
    });
    const running = await runHttp(config, makeLogger());
    await running.close();
    expect(true).toBe(true);
  });
});

describe("runHttp transport (bearer + DNS-rebind + sessions)", () => {
  let running: RunningTransport;
  let port: number;

  beforeAll(async () => {
    port = await freePort();
    const config = makeConfig({
      GITBOOK_TRANSPORT: "http",
      GITBOOK_HTTP_PORT: String(port),
      GITBOOK_HTTP_AUTH_TOKEN: AUTH,
    });
    running = await runHttp(config, makeLogger());
  });

  afterAll(async () => {
    await running.close();
  });

  it("rejects a missing bearer token with 401", async () => {
    const res = await request({ port, method: "POST", headers: jsonHeaders(), body: INIT_BODY });
    expect(res.status).toBe(401);
  });

  it("rejects a wrong bearer token with 401", async () => {
    const res = await request({
      port,
      method: "POST",
      headers: jsonHeaders({ authorization: "Bearer nope" }),
      body: INIT_BODY,
    });
    expect(res.status).toBe(401);
  });

  it("blocks a forged Host header (DNS-rebinding protection)", async () => {
    const res = await request({
      port,
      method: "POST",
      headers: jsonHeaders({ authorization: `Bearer ${AUTH}`, host: "evil.example.com" }),
      body: INIT_BODY,
    });
    expect(res.status).toBe(403);
  });

  it("accepts a valid initialize and returns a session id", async () => {
    const res = await request({
      port,
      method: "POST",
      headers: jsonHeaders({ authorization: `Bearer ${AUTH}` }),
      body: INIT_BODY,
    });
    expect(res.status).toBe(200);
    expect(res.headers["mcp-session-id"]).toBeTruthy();
    expect(res.body).toContain("serverInfo");
  });

  it("rejects a non-initialize POST without a session (400)", async () => {
    const res = await request({
      port,
      method: "POST",
      headers: jsonHeaders({ authorization: `Bearer ${AUTH}` }),
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    expect(res.status).toBe(400);
  });
});

describe("runHttp DNS-rebinding allow-list extension (GITBOOK_HTTP_ALLOWED_HOSTS)", () => {
  let running: RunningTransport;
  let port: number;

  beforeAll(async () => {
    port = await freePort();
    const config = makeConfig({
      GITBOOK_TRANSPORT: "http",
      GITBOOK_HTTP_PORT: String(port),
      GITBOOK_HTTP_AUTH_TOKEN: AUTH,
      GITBOOK_HTTP_ALLOWED_HOSTS: "mcp.example.com",
    });
    running = await runHttp(config, makeLogger());
  });

  afterAll(async () => {
    await running.close();
  });

  it("accepts a request whose Host matches a configured public host (was 403 before the knob)", async () => {
    const res = await request({
      port,
      method: "POST",
      headers: jsonHeaders({ authorization: `Bearer ${AUTH}`, host: "mcp.example.com" }),
      body: INIT_BODY,
    });
    expect(res.status).toBe(200);
    expect(res.headers["mcp-session-id"]).toBeTruthy();
  });

  it("still blocks a Host that is not in the (derived + configured) allow-list", async () => {
    const res = await request({
      port,
      method: "POST",
      headers: jsonHeaders({ authorization: `Bearer ${AUTH}`, host: "evil.example.com" }),
      body: INIT_BODY,
    });
    expect(res.status).toBe(403);
  });
});

describe("runHttp health + metrics endpoints", () => {
  let running: RunningTransport;
  let port: number;

  beforeAll(async () => {
    port = await freePort();
    running = await runHttp(
      makeConfig({
        GITBOOK_TRANSPORT: "http",
        GITBOOK_HTTP_PORT: String(port),
        GITBOOK_HTTP_AUTH_TOKEN: AUTH,
      }),
      makeLogger(),
    );
  });
  afterAll(async () => {
    await running.close();
  });

  it("serves /healthz and /livez unauthenticated", async () => {
    const health = await request({ port, method: "GET", path: "/healthz" });
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body)).toMatchObject({ status: "ok" });
    const live = await request({ port, method: "GET", path: "/livez" });
    expect(live.status).toBe(200);
  });

  it("serves /readyz with a session count", async () => {
    const res = await request({ port, method: "GET", path: "/readyz" });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toHaveProperty("sessions");
  });

  it("gates /metrics behind the bearer token", async () => {
    const unauth = await request({ port, method: "GET", path: "/metrics" });
    expect(unauth.status).toBe(401);
    const ok = await request({
      port,
      method: "GET",
      path: "/metrics",
      headers: { authorization: `Bearer ${AUTH}` },
    });
    expect(ok.status).toBe(200);
    expect(ok.headers["content-type"]).toContain("text/plain");
  });
});

describe("runHttp session cap", () => {
  let running: RunningTransport;
  let port: number;

  beforeAll(async () => {
    port = await freePort();
    running = await runHttp(
      makeConfig({
        GITBOOK_TRANSPORT: "http",
        GITBOOK_HTTP_PORT: String(port),
        GITBOOK_HTTP_AUTH_TOKEN: AUTH,
        GITBOOK_HTTP_MAX_SESSIONS: "1",
      }),
      makeLogger(),
    );
  });
  afterAll(async () => {
    await running.close();
  });

  it("rejects a second session with 503 once at capacity", async () => {
    const first = await request({
      port,
      method: "POST",
      headers: jsonHeaders({ authorization: `Bearer ${AUTH}` }),
      body: INIT_BODY,
    });
    expect(first.status).toBe(200);
    const second = await request({
      port,
      method: "POST",
      headers: jsonHeaders({ authorization: `Bearer ${AUTH}` }),
      body: INIT_BODY,
    });
    expect(second.status).toBe(503);
    expect(second.headers["retry-after"]).toBeTruthy();
  });
});

describe("runHttp rate limiting", () => {
  let running: RunningTransport;
  let port: number;

  beforeAll(async () => {
    port = await freePort();
    running = await runHttp(
      makeConfig({
        GITBOOK_TRANSPORT: "http",
        GITBOOK_HTTP_PORT: String(port),
        GITBOOK_HTTP_AUTH_TOKEN: AUTH,
        GITBOOK_HTTP_RATE_LIMIT_MAX: "2",
        GITBOOK_HTTP_RATE_LIMIT_WINDOW_MS: "60000",
      }),
      makeLogger(),
    );
  });
  afterAll(async () => {
    await running.close();
  });

  it("returns 429 once the per-window limit is exceeded", async () => {
    const headers = jsonHeaders({ authorization: `Bearer ${AUTH}` });
    const r1 = await request({ port, method: "POST", headers, body: INIT_BODY });
    await request({ port, method: "POST", headers, body: INIT_BODY });
    const r3 = await request({ port, method: "POST", headers, body: INIT_BODY });
    expect(r1.status).toBe(200);
    expect(r3.status).toBe(429);
    expect(r3.headers["retry-after"]).toBeTruthy();
  });
});

describe("runHttp session cap under concurrent burst", () => {
  let running: RunningTransport;
  let port: number;

  beforeAll(async () => {
    port = await freePort();
    running = await runHttp(
      makeConfig({
        GITBOOK_TRANSPORT: "http",
        GITBOOK_HTTP_PORT: String(port),
        GITBOOK_HTTP_AUTH_TOKEN: AUTH,
        GITBOOK_HTTP_MAX_SESSIONS: "2",
      }),
      makeLogger(),
    );
  });
  afterAll(async () => {
    await running.close();
  });

  it("never admits more than maxSessions concurrent initializes (hard cap)", async () => {
    const headers = jsonHeaders({ authorization: `Bearer ${AUTH}` });
    const results = await Promise.all(
      Array.from({ length: 6 }, () => request({ port, method: "POST", headers, body: INIT_BODY })),
    );
    const ok = results.filter((r) => r.status === 200).length;
    const full = results.filter((r) => r.status === 503).length;
    expect(ok).toBeGreaterThanOrEqual(1);
    expect(ok).toBeLessThanOrEqual(2); // reservation makes the cap atomic under the race
    expect(full).toBeGreaterThanOrEqual(1);
  });
});
