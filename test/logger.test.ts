import { describe, it, expect, vi } from "vitest";
import { createLogger } from "../src/logger.js";
import { runWithRequestContext } from "../src/request-context.js";

/** Capture every line the logger writes to stderr and parse each as JSON. */
function captureStderr() {
  const lines: string[] = [];
  const spy = vi
    .spyOn(process.stderr, "write")
    .mockImplementation((chunk: string | Uint8Array): boolean => {
      lines.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      return true;
    });
  return {
    restore: () => spy.mockRestore(),
    records: (): Record<string, unknown>[] =>
      lines.map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

describe("logger redaction (security invariant)", () => {
  it("scrubs the literal token from the message and nested fields/arrays", () => {
    const cap = captureStderr();
    const secret = "tok_super_secret_1234";
    const logger = createLogger({ level: "debug", redactSecret: secret });
    logger.info(`leak ${secret} here`, {
      nested: { url: `https://x/${secret}/p` },
      list: [secret, "ok"],
    });
    cap.restore();
    const rec = cap.records()[0]!;
    expect(JSON.stringify(rec)).not.toContain(secret);
    expect(rec.msg).toContain("[REDACTED]");
    expect((rec.nested as { url: string }).url).toContain("[REDACTED]");
    expect((rec.list as string[])[0]).toBe("[REDACTED]");
    expect((rec.list as string[])[1]).toBe("ok");
  });

  it("masks secret-looking keys even when deeply nested", () => {
    const cap = captureStderr();
    const logger = createLogger({ level: "debug" });
    logger.info("x", {
      authorization: "Bearer abc",
      deep: { apiKey: "k", api_key: "k2", password: "p", token: "t" },
    });
    cap.restore();
    const rec = cap.records()[0]!;
    expect(rec.authorization).toBe("[REDACTED]");
    const deep = rec.deep as Record<string, string>;
    expect(deep.apiKey).toBe("[REDACTED]");
    expect(deep.api_key).toBe("[REDACTED]");
    expect(deep.password).toBe("[REDACTED]");
    expect(deep.token).toBe("[REDACTED]");
  });

  it("does NOT substring-scrub a short secret (<6 chars)", () => {
    const cap = captureStderr();
    const logger = createLogger({ level: "debug", redactSecret: "abc" });
    logger.info("value abc xyz");
    cap.restore();
    expect(cap.records()[0]!.msg).toBe("value abc xyz");
  });

  it("respects the minimum level", () => {
    const cap = captureStderr();
    const logger = createLogger({ level: "warn" });
    logger.debug("d");
    logger.info("i");
    logger.warn("w");
    logger.error("e");
    cap.restore();
    expect(cap.records().map((r) => r.msg)).toEqual(["w", "e"]);
  });

  it("carries child bindings on every line", () => {
    const cap = captureStderr();
    const logger = createLogger({ level: "debug" }).child({ sessionId: "S1" });
    logger.info("hi");
    cap.restore();
    expect(cap.records()[0]!.sessionId).toBe("S1");
  });

  it("stamps the active requestId/tool from request context", () => {
    const cap = captureStderr();
    const logger = createLogger({ level: "debug" });
    runWithRequestContext({ requestId: "req-1", tool: "gitbook_whoami" }, () => {
      logger.info("inside");
    });
    logger.info("outside");
    cap.restore();
    const recs = cap.records();
    expect(recs[0]).toMatchObject({ msg: "inside", requestId: "req-1", tool: "gitbook_whoami" });
    expect(recs[1]!.requestId).toBeUndefined();
  });
});
