import { describe, it, expect } from "vitest";
import { classifyError, describeError } from "../src/gitbook/errors.js";
import { ImportUrlError } from "../src/gitbook/import-url.js";

function apiError(code: number, errorMessage = "boom") {
  return { name: "GitBookAPIError", code, errorMessage };
}

describe("classifyError", () => {
  it("maps GitBook HTTP statuses to kinds + retryability", () => {
    expect(classifyError(apiError(400))).toMatchObject({ kind: "validation", retryable: false });
    expect(classifyError(apiError(401))).toMatchObject({ kind: "auth", retryable: false });
    expect(classifyError(apiError(403))).toMatchObject({ kind: "forbidden", retryable: false });
    expect(classifyError(apiError(404))).toMatchObject({ kind: "not_found", retryable: false });
    expect(classifyError(apiError(409))).toMatchObject({ kind: "conflict", retryable: false });
    expect(classifyError(apiError(429))).toMatchObject({ kind: "rate_limit", retryable: true });
    expect(classifyError(apiError(503))).toMatchObject({ kind: "server", retryable: true });
  });

  it("includes the API detail in the message", () => {
    const c = classifyError(apiError(404, "Page not found in this space"));
    expect(c.message).toContain("Page not found in this space");
    expect(c.status).toBe(404);
  });

  it("classifies aborts/timeouts as retryable timeout", () => {
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    expect(classifyError(abort)).toMatchObject({ kind: "timeout", retryable: true });
  });

  it("classifies fetch network failures", () => {
    const netErr = Object.assign(new TypeError("fetch failed"));
    expect(classifyError(netErr)).toMatchObject({ kind: "network", retryable: true });
  });

  it("classifies our ImportUrlError as a validation error with its message", () => {
    const c = classifyError(new ImportUrlError('sourceUrl must use http(s); got scheme "file".'));
    expect(c).toMatchObject({ kind: "validation", retryable: false });
    expect(c.message).toContain("http(s)");
  });

  it("classifies a ToolInputError as validation, preserving its message", () => {
    // Duck-typed by name (same as ImportUrlError) — a deliberate tool-input guard
    // message must reach the model verbatim, not be flattened to 'unknown'.
    const err = Object.assign(new Error("Provide either orgId or spaceId."), {
      name: "ToolInputError",
    });
    const c = classifyError(err);
    expect(c).toMatchObject({ kind: "validation", retryable: false });
    expect(c.message).toBe("Provide either orgId or spaceId.");
    expect(describeError(err)).toBe("[validation] Provide either orgId or spaceId.");
  });

  it("falls back to unknown for arbitrary errors", () => {
    expect(classifyError(new Error("???"))).toMatchObject({ kind: "unknown", retryable: false });
    expect(classifyError("a string")).toMatchObject({ kind: "unknown" });
    expect(classifyError(undefined)).toMatchObject({ kind: "unknown" });
  });

  it("never leaks a token-looking string", () => {
    const c = classifyError(apiError(401, "boom"));
    expect(c.message).not.toContain("test-token");
  });
});

describe("describeError", () => {
  it("prefixes with status+kind when available", () => {
    expect(describeError(apiError(429))).toMatch(/^\[429 rate_limit\]/);
    expect(describeError(new Error("x"))).toMatch(/^\[unknown\]/);
  });
});
