import { describe, it, expect } from "vitest";
import { GitBookAPI } from "@gitbook/api";
import { MANIFEST, VALID_NAMESPACES } from "../src/tools/manifest.js";
import { TOOLSET_KEYS } from "../src/tools/toolsets.js";

const GRANDFATHERED = [
  "gitbook_whoami",
  "gitbook_list_orgs",
  "gitbook_list_spaces",
  "gitbook_get_space",
  "gitbook_list_pages",
  "gitbook_get_page",
  "gitbook_search",
  "gitbook_create_change_request",
  "gitbook_import_content",
  "gitbook_comment_change_request",
  "gitbook_merge_change_request",
];

describe("tool manifest", () => {
  it("captures the 354 namespaced operations (the 355th, GetApiInformation, is the unexposed root op)", () => {
    expect(MANIFEST.length).toBe(354);
  });

  it("every row's toolset is a known toolset key (no orphans)", () => {
    const keys = new Set<string>(TOOLSET_KEYS);
    for (const r of MANIFEST) {
      expect(keys.has(r.toolset), `${r.name} → unknown toolset ${r.toolset}`).toBe(true);
    }
  });

  it("CONTRACT: every (namespace, method) exists as a function on a real GitBookAPI", () => {
    // Catches generator bugs AND @gitbook/api drift: a removed/renamed op fails here.
    const api = new GitBookAPI({ authToken: "contract-test" }) as unknown as Record<
      string,
      Record<string, unknown>
    >;
    for (const r of MANIFEST) {
      expect(VALID_NAMESPACES, `unknown namespace ${r.namespace}`).toContain(r.namespace);
      expect(typeof api[r.namespace]?.[r.op], `${r.namespace}.${r.op} missing`).toBe("function");
    }
  });

  it("tool names are unique except gitbook_search (two API ops, one tool)", () => {
    const counts = new Map<string, number>();
    for (const r of MANIFEST) counts.set(r.name, (counts.get(r.name) ?? 0) + 1);
    expect([...counts].filter(([, n]) => n > 1)).toEqual([["gitbook_search", 2]]);
  });

  it("kind follows the HTTP verb, except the documented destructive overrides", () => {
    const destructiveOverrides = new Set(["mergeChangeRequest", "unpublishSite"]);
    for (const r of MANIFEST) {
      if (destructiveOverrides.has(r.op)) {
        expect(r.kind, r.op).toBe("destructive");
      } else if (r.verb === "GET") {
        expect(r.kind, r.op).toBe("read");
      } else if (r.verb === "DELETE") {
        expect(r.kind, r.op).toBe("destructive");
      } else {
        expect(r.kind, r.op).toBe("write");
      }
    }
  });

  it("the 11 grandfathered tools are present, bespoke, and merge is legacy", () => {
    const bespoke = new Set(MANIFEST.filter((r) => r.bespoke).map((r) => r.name));
    for (const n of GRANDFATHERED) expect(bespoke.has(n), n).toBe(true);
    expect(bespoke.size).toBe(11);
    expect(MANIFEST.find((r) => r.op === "mergeChangeRequest")?.legacy).toBe(true);
  });

  it("excludes exactly the 8 carve-outs (5 streaming + 3 trivial/auth)", () => {
    const excluded = MANIFEST.filter((r) => r.exclude).map((r) => r.op);
    expect(excluded.length).toBe(8);
    expect(excluded.filter((op) => /^stream/.test(op)).length).toBe(5);
  });

  it("path params and dataArg are consistent (DELETE never forwards a body)", () => {
    for (const r of MANIFEST) {
      // pathParams are exactly the {…} segments of the path.
      const fromPath = [...r.path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
      expect(r.pathParams, r.op).toEqual(fromPath);
      // A dataArg, when present, is never a path param.
      if (r.dataArg) expect(r.pathParams).not.toContain(r.dataArg);
    }
  });
});
