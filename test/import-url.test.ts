import { describe, it, expect } from "vitest";
import { isSafeImportUrl, assertSafeImportUrl, ImportUrlError } from "../src/gitbook/import-url.js";

describe("import URL validation (scheme + credential checks)", () => {
  it("accepts http(s) URLs without embedded credentials", () => {
    expect(isSafeImportUrl("https://example.com/post")).toBe(true);
    expect(isSafeImportUrl("http://example.com")).toBe(true);
    expect(assertSafeImportUrl("https://example.com/x")).toBe("https://example.com/x");
  });

  it("rejects non-http(s) schemes (file/gopher/ftp/javascript)", () => {
    for (const u of ["file:///etc/passwd", "gopher://x", "ftp://h/y", "javascript:alert(1)"]) {
      expect(isSafeImportUrl(u)).toBe(false);
      expect(() => assertSafeImportUrl(u)).toThrow(ImportUrlError);
    }
  });

  it("rejects URLs with embedded credentials (user:pass@)", () => {
    expect(isSafeImportUrl("https://user:pass@example.com/")).toBe(false);
    expect(isSafeImportUrl("https://user@example.com/")).toBe(false);
    expect(() => assertSafeImportUrl("https://user:pass@example.com/")).toThrow(/credentials/i);
  });

  it("rejects malformed URLs", () => {
    expect(isSafeImportUrl("not a url")).toBe(false);
    expect(isSafeImportUrl("")).toBe(false);
    expect(() => assertSafeImportUrl("not a url")).toThrow(ImportUrlError);
  });
});
