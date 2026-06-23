import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Config } from "../src/config.js";
import { createServer } from "../src/server.js";
import { MANIFEST } from "../src/tools/manifest.js";
import { shouldRegister } from "../src/tools/index.js";
import { makeConfig, makeLogger, makeMockClient } from "./helpers.js";

/** The exact set of tool names the manifest selects for a config (de-duped). */
function expectedTools(config: Config): string[] {
  return [...new Set(MANIFEST.filter((r) => shouldRegister(r, config)).map((r) => r.name))].sort();
}

async function connect(config: Config) {
  const gitbook = makeMockClient({
    getAuthenticatedUser: async () => ({ id: "u1", displayName: "Ada" }),
    getPage: async () => ({ id: "p1", markdown: "# Hello" }),
  });
  const { server } = createServer(config, makeLogger(), gitbook);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "conformance-test", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return {
    client,
    [Symbol.asyncDispose]: async () => {
      await client.close();
      await server.close();
    },
  };
}

describe("MCP protocol conformance", () => {
  it("lists exactly the manifest-selected tools by default (core + change-requests)", async () => {
    const config = makeConfig();
    const s = await connect(config);
    try {
      const { tools } = await s.client.listTools();
      // Live tools/list bijects with the manifest gating logic.
      expect(tools.map((t) => t.name).sort()).toEqual(expectedTools(config));
      // The 11 grandfathered tools are present, including the legacy merge tool
      // (destructive but exempt from the allow-destructive opt-in).
      const names = new Set(tools.map((t) => t.name));
      expect(names.has("gitbook_whoami")).toBe(true);
      expect(names.has("gitbook_merge_change_request")).toBe(true);
      expect(names.has("gitbook_import_content")).toBe(true);
    } finally {
      await s[Symbol.asyncDispose]();
    }
  });

  it("read-only mode strips every write/destructive tool", async () => {
    const config = makeConfig({ GITBOOK_READONLY: "true" });
    const s = await connect(config);
    try {
      const { tools } = await s.client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(expectedTools(config));
      // No write/destructive tools — merge & import are gone in read-only mode.
      expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
      const names = new Set(tools.map((t) => t.name));
      expect(names.has("gitbook_import_content")).toBe(false);
      expect(names.has("gitbook_merge_change_request")).toBe(false);
    } finally {
      await s[Symbol.asyncDispose]();
    }
  });

  it("destructive opt-in gates NEW deletes but not the legacy merge", async () => {
    // all toolsets, writes on, destructive opt-in OFF.
    const gated = makeConfig({ GITBOOK_TOOLSETS: "all" });
    const s1 = await connect(gated);
    try {
      const names = new Set((await s1.client.listTools()).tools.map((t) => t.name));
      expect(names.has("gitbook_delete_site_by_id")).toBe(false); // new destructive: gated
      expect(names.has("gitbook_merge_change_request")).toBe(true); // legacy: exempt
    } finally {
      await s1[Symbol.asyncDispose]();
    }
    // Same, but with the destructive opt-in ON.
    const allowed = makeConfig({ GITBOOK_TOOLSETS: "all", GITBOOK_ALLOW_DESTRUCTIVE: "true" });
    const s2 = await connect(allowed);
    try {
      const names = new Set((await s2.client.listTools()).tools.map((t) => t.name));
      expect(names.has("gitbook_delete_site_by_id")).toBe(true);
    } finally {
      await s2[Symbol.asyncDispose]();
    }
  });

  it("round-trips a tools/call (gitbook_whoami)", async () => {
    const s = await connect(makeConfig());
    try {
      const res = await s.client.callTool({ name: "gitbook_whoami", arguments: {} });
      expect(res.isError).toBeFalsy();
      expect(res.structuredContent).toEqual({ id: "u1", displayName: "Ada" });
    } finally {
      await s[Symbol.asyncDispose]();
    }
  });

  it("surfaces invalid tool arguments as an isError result", async () => {
    const s = await connect(makeConfig());
    try {
      // gitbook_get_page requires pageId; omit it. The SDK validates inputSchema
      // and returns an isError tool result (not a rejected call) in 1.29.
      const res = await s.client.callTool({
        name: "gitbook_get_page",
        arguments: { spaceId: "s1" },
      });
      expect(res.isError).toBe(true);
      expect(JSON.stringify(res.content)).toMatch(/validation|pageId/i);
    } finally {
      await s[Symbol.asyncDispose]();
    }
  });

  it("exposes the page resource template and reads a page", async () => {
    const s = await connect(makeConfig());
    try {
      const { resourceTemplates } = await s.client.listResourceTemplates();
      expect(resourceTemplates.map((r) => r.uriTemplate)).toContain("gitbook://{spaceId}/{pageId}");

      const read = await s.client.readResource({ uri: "gitbook://s1/p1" });
      expect(read.contents[0]).toMatchObject({ mimeType: "text/markdown", text: "# Hello" });
    } finally {
      await s[Symbol.asyncDispose]();
    }
  });

  it("resource read errors are classified and token-redacted (not raw)", async () => {
    const secret = "gb_api_supersecrettoken_1234567890";
    const gitbook = makeMockClient({
      getPage: async () => {
        // A raw error that embeds the token — must be classified AND scrubbed.
        throw {
          name: "GitBookAPIError",
          code: 404,
          errorMessage: `not found (token=${secret})`,
        };
      },
    });
    const { server } = createServer(makeConfig({ GITBOOK_TOKEN: secret }), makeLogger(), gitbook);
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "conformance-test", version: "0.0.0" });
    await Promise.all([client.connect(ct), server.connect(st)]);
    try {
      await expect(client.readResource({ uri: "gitbook://s1/p1" })).rejects.toThrow(
        /not_found|not found/i,
      );
      // The token must never reach the client, even though the upstream error embedded it.
      await expect(client.readResource({ uri: "gitbook://s1/p1" })).rejects.not.toThrow(
        new RegExp(secret),
      );
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("rejects gitbook_import_content with a non-http(s) sourceUrl (SSRF guard)", async () => {
    const s = await connect(makeConfig());
    try {
      const res = await s.client.callTool({
        name: "gitbook_import_content",
        arguments: { orgId: "o1", spaceId: "s1", sourceUrl: "file:///etc/passwd" },
      });
      expect(res.isError).toBe(true);
      expect(JSON.stringify(res.content)).toMatch(/sourceUrl|http|credential/i);
    } finally {
      await s[Symbol.asyncDispose]();
    }
  });
});
