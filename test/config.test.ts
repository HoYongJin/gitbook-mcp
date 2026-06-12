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
    expect(c.logLevel).toBe("info");
    expect(c.request.timeoutMs).toBe(30000);
    expect(c.request.maxRetries).toBe(5);
    expect(c.request.maxPages).toBe(20);
  });

  it("throws ConfigError when the token is missing", () => {
    expect(() => loadConfig({}, [])).toThrow(ConfigError);
  });

  it("throws ConfigError when the token is empty/whitespace", () => {
    expect(() => loadConfig({ GITBOOK_TOKEN: "   " }, [])).toThrow(ConfigError);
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

  it("returns a frozen config object", () => {
    const c = loadConfig(base, []);
    expect(Object.isFrozen(c)).toBe(true);
    expect(Object.isFrozen(c.http)).toBe(true);
    expect(Object.isFrozen(c.request)).toBe(true);
  });
});
