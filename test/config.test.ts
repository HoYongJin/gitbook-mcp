import { describe, it, expect } from "vitest";
import { loadConfig, ConfigError } from "../src/config.js";

const base = { GITBOOK_TOKEN: "tok_12345" };

describe("loadConfig", () => {
  it("parses a minimal valid env with sane defaults", () => {
    const c = loadConfig(base, []);
    expect(c.token).toBe("tok_12345");
    expect(c.endpoint).toBe("https://api.gitbook.com");
    expect(c.readOnly).toBe(false);
    expect(c.transport).toBe("stdio");
    expect(c.http.host).toBe("127.0.0.1");
    expect(c.http.port).toBe(3000);
    expect(c.http.maxSessions).toBe(256);
    expect(c.http.sessionIdleTtlMs).toBe(300000);
    expect(c.http.sessionMaxLifetimeMs).toBe(3600000);
    expect(c.http.trustProxy).toBe(false);
    expect(c.http.allowedHosts).toEqual([]);
    expect(c.http.allowedOrigins).toEqual([]);
    expect(c.http.rateLimit).toEqual({ windowMs: 60000, max: 120 });
    expect(c.logLevel).toBe("info");
    expect(c.request.timeoutMs).toBe(30000);
    expect(c.request.maxRetries).toBe(5);
    expect(c.request.maxConcurrency).toBe(8);
  });

  it("throws ConfigError when the token is missing", () => {
    expect(() => loadConfig({}, [])).toThrow(ConfigError);
  });

  it("throws ConfigError when the token is empty/whitespace", () => {
    expect(() => loadConfig({ GITBOOK_TOKEN: "   " }, [])).toThrow(ConfigError);
  });

  it("rejects a token shorter than the redaction floor (keeps all tokens redactable)", () => {
    expect(() => loadConfig({ GITBOOK_TOKEN: "abc" }, [])).toThrow(ConfigError);
    expect(loadConfig({ GITBOOK_TOKEN: "abcdef" }, []).token).toBe("abcdef");
  });

  it("coerces GITBOOK_READONLY truthy strings", () => {
    for (const v of ["true", "1", "yes", "on", "TRUE"]) {
      expect(loadConfig({ ...base, GITBOOK_READONLY: v }, []).readOnly).toBe(true);
    }
    for (const v of ["false", "0", "no", ""]) {
      expect(loadConfig({ ...base, GITBOOK_READONLY: v }, []).readOnly).toBe(false);
    }
  });

  it("lets --read-only argv force read-only on", () => {
    expect(loadConfig(base, ["--read-only"]).readOnly).toBe(true);
    expect(loadConfig({ ...base, GITBOOK_READONLY: "false" }, ["--read-only"]).readOnly).toBe(true);
  });

  it("lets --http / --stdio argv override the transport", () => {
    expect(loadConfig(base, ["--http"]).transport).toBe("http");
    expect(loadConfig({ ...base, GITBOOK_TRANSPORT: "http" }, ["--stdio"]).transport).toBe("stdio");
  });

  it("parses --port and rejects invalid ports", () => {
    expect(loadConfig(base, ["--port", "8080"]).http.port).toBe(8080);
    expect(() => loadConfig(base, ["--port", "nope"])).toThrow(ConfigError);
    expect(() => loadConfig(base, ["--port", "70000"])).toThrow(ConfigError);
  });

  it("validates the endpoint is a URL", () => {
    expect(() => loadConfig({ ...base, GITBOOK_ENDPOINT: "not-a-url" }, [])).toThrow(ConfigError);
    expect(loadConfig({ ...base, GITBOOK_ENDPOINT: "https://eu.gitbook.com" }, []).endpoint).toBe(
      "https://eu.gitbook.com",
    );
  });

  it("rejects out-of-range numeric knobs", () => {
    expect(() => loadConfig({ ...base, GITBOOK_TIMEOUT_MS: "10" }, [])).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, GITBOOK_MAX_RETRIES: "99" }, [])).toThrow(ConfigError);
  });

  it("parses the new http + concurrency knobs", () => {
    const c = loadConfig(
      {
        ...base,
        GITBOOK_HTTP_MAX_SESSIONS: "10",
        GITBOOK_HTTP_SESSION_TTL_MS: "120000",
        GITBOOK_HTTP_TRUST_PROXY: "true",
        GITBOOK_HTTP_RATE_LIMIT_WINDOW_MS: "30000",
        GITBOOK_HTTP_RATE_LIMIT_MAX: "50",
        GITBOOK_MAX_CONCURRENCY: "4",
      },
      [],
    );
    expect(c.http.maxSessions).toBe(10);
    expect(c.http.sessionIdleTtlMs).toBe(120000);
    expect(c.http.trustProxy).toBe(true);
    expect(c.http.rateLimit).toEqual({ windowMs: 30000, max: 50 });
    expect(c.request.maxConcurrency).toBe(4);
    expect(Object.isFrozen(c.http.rateLimit)).toBe(true);
  });

  it("parses comma-separated DNS-rebinding allow-list extensions (trimmed, empties dropped)", () => {
    const c = loadConfig(
      {
        ...base,
        GITBOOK_HTTP_ALLOWED_HOSTS: "mcp.example.com, mcp.example.com:8080 ,",
        GITBOOK_HTTP_ALLOWED_ORIGINS: "https://mcp.example.com",
      },
      [],
    );
    expect(c.http.allowedHosts).toEqual(["mcp.example.com", "mcp.example.com:8080"]);
    expect(c.http.allowedOrigins).toEqual(["https://mcp.example.com"]);
  });

  it("rejects out-of-range new knobs", () => {
    expect(() => loadConfig({ ...base, GITBOOK_MAX_CONCURRENCY: "0" }, [])).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, GITBOOK_HTTP_MAX_SESSIONS: "0" }, [])).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, GITBOOK_HTTP_RATE_LIMIT_MAX: "-1" }, [])).toThrow(
      ConfigError,
    );
  });

  it("returns a frozen config object", () => {
    const c = loadConfig(base, []);
    expect(Object.isFrozen(c)).toBe(true);
    expect(Object.isFrozen(c.http)).toBe(true);
    expect(Object.isFrozen(c.request)).toBe(true);
  });

  describe("toolsets + destructive opt-in", () => {
    it("defaults to core + change-requests, destructive off", () => {
      const c = loadConfig(base, []);
      expect([...c.enabledToolsets].sort()).toEqual(["change-requests", "core"]);
      expect(c.allowDestructive).toBe(false);
    });

    it("GITBOOK_TOOLSETS=all enables every toolset", () => {
      const c = loadConfig({ ...base, GITBOOK_TOOLSETS: "all" }, []);
      expect(c.enabledToolsets.has("org-admin")).toBe(true);
      expect(c.enabledToolsets.has("sites")).toBe(true);
      expect(c.enabledToolsets.size).toBeGreaterThanOrEqual(11);
    });

    it("parses an explicit CSV toolset list (trimmed)", () => {
      const c = loadConfig({ ...base, GITBOOK_TOOLSETS: " sites , collections " }, []);
      expect([...c.enabledToolsets].sort()).toEqual(["collections", "sites"]);
    });

    it("empty/whitespace GITBOOK_TOOLSETS falls back to the defaults (not empty)", () => {
      const c = loadConfig({ ...base, GITBOOK_TOOLSETS: "  ,  " }, []);
      expect([...c.enabledToolsets].sort()).toEqual(["change-requests", "core"]);
    });

    it("fails closed on an unknown toolset key", () => {
      expect(() => loadConfig({ ...base, GITBOOK_TOOLSETS: "core,bogus" }, [])).toThrow(
        ConfigError,
      );
    });

    it("coerces GITBOOK_ALLOW_DESTRUCTIVE and honors --allow-destructive", () => {
      expect(loadConfig({ ...base, GITBOOK_ALLOW_DESTRUCTIVE: "true" }, []).allowDestructive).toBe(
        true,
      );
      expect(loadConfig(base, ["--allow-destructive"]).allowDestructive).toBe(true);
    });

    it("--toolsets overrides and requires a value", () => {
      expect([...loadConfig(base, ["--toolsets", "git"]).enabledToolsets]).toEqual(["git"]);
      expect(() => loadConfig(base, ["--toolsets"])).toThrow(ConfigError);
      expect(() => loadConfig(base, ["--toolsets", "--http"])).toThrow(ConfigError);
    });
  });
});
