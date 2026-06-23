import { describe, it, expect, vi } from "vitest";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { registerTools } from "../src/tools/index.js";
import type { ToolContext } from "../src/tools/shared.js";
import { type ClientOverrides, makeConfig, makeLogger, makeMockClient } from "./helpers.js";

interface Captured {
  config: { annotations?: ToolAnnotations };
  handler: (args: Record<string, unknown>) => Promise<CallToolResult>;
}

function captureServer() {
  const tools = new Map<string, Captured>();
  const server = {
    registerTool: (name: string, config: Captured["config"], handler: Captured["handler"]) => {
      tools.set(name, { config, handler });
    },
    registerResource: () => {},
  } as unknown as McpServer;
  return { server, tools };
}

function ctxWith(client: ClientOverrides = {}, env: Record<string, string> = {}): ToolContext {
  return {
    gitbook: makeMockClient(client),
    logger: makeLogger(),
    config: makeConfig(env),
  };
}

describe("registerTools gating", () => {
  it("registers 11 tools by default (read + write)", () => {
    const { server, tools } = captureServer();
    const names = registerTools(server, ctxWith({}));
    expect(names).toHaveLength(11);
    expect(tools.size).toBe(11);
    expect(tools.has("gitbook_merge_change_request")).toBe(true);
  });

  it("registers only the 7 read tools in read-only mode", () => {
    const { server, tools } = captureServer();
    const names = registerTools(server, ctxWith({}, { GITBOOK_READONLY: "true" }));
    expect(names).toHaveLength(7);
    expect(tools.has("gitbook_create_change_request")).toBe(false);
    expect(tools.has("gitbook_import_content")).toBe(false);
    expect(tools.has("gitbook_merge_change_request")).toBe(false);
  });
});

describe("tool annotations", () => {
  it("marks read tools readOnly and merge destructive", () => {
    const { server, tools } = captureServer();
    registerTools(server, ctxWith({}));
    expect(tools.get("gitbook_whoami")!.config.annotations?.readOnlyHint).toBe(true);
    expect(tools.get("gitbook_create_change_request")!.config.annotations?.readOnlyHint).toBe(
      false,
    );
    expect(tools.get("gitbook_merge_change_request")!.config.annotations?.destructiveHint).toBe(
      true,
    );
  });
});

describe("tool handlers", () => {
  it("gitbook_whoami returns the user as text + structuredContent", async () => {
    const getAuthenticatedUser = vi.fn(async () => ({ id: "u1", displayName: "Ada" }));
    const { server, tools } = captureServer();
    registerTools(server, ctxWith({ getAuthenticatedUser }));
    const res = await tools.get("gitbook_whoami")!.handler({});
    expect(getAuthenticatedUser).toHaveBeenCalled();
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toEqual({ id: "u1", displayName: "Ada" });
    expect(res.content?.[0]).toMatchObject({ type: "text" });
  });

  it("gitbook_get_page defaults to markdown format", async () => {
    const getPage = vi.fn(async () => ({ id: "p1", markdown: "# Hi" }));
    const { server, tools } = captureServer();
    registerTools(server, ctxWith({ getPage }));
    await tools.get("gitbook_get_page")!.handler({ spaceId: "s1", pageId: "p1" });
    expect(getPage).toHaveBeenCalledWith("s1", "p1", "markdown");
  });

  it("gitbook_search requires exactly one of orgId/spaceId", async () => {
    const searchOrganization = vi.fn(async () => ({ items: [], nextCursor: undefined }));
    const searchSpace = vi.fn(async () => ({ items: [], nextCursor: undefined }));
    const { server, tools } = captureServer();
    registerTools(server, ctxWith({ searchOrganization, searchSpace }));
    const search = tools.get("gitbook_search")!.handler;

    const neither = await search({ query: "x" });
    expect(neither.isError).toBe(true);
    // The validation guidance must REACH the model verbatim — not be flattened to
    // the generic "[unknown] The GitBook API request failed." (regression: plain
    // Error messages were swallowed by classifyError's unknown fallback).
    expect((neither.content?.[0] as { text: string }).text).toMatch(
      /Provide either orgId or spaceId/,
    );
    expect((neither.content?.[0] as { text: string }).text).not.toMatch(/unknown/i);

    const both = await search({ query: "x", orgId: "o1", spaceId: "s1" });
    expect(both.isError).toBe(true);
    expect((both.content?.[0] as { text: string }).text).toMatch(/only one of orgId or spaceId/);

    await search({ query: "x", orgId: "o1" });
    expect(searchOrganization).toHaveBeenCalledWith("o1", "x", {
      limit: undefined,
      cursor: undefined,
    });

    await search({ query: "x", spaceId: "s1" });
    expect(searchSpace).toHaveBeenCalledWith("s1", "x", { limit: undefined, cursor: undefined });
  });

  it("turns a thrown GitBook error into a clean isError result", async () => {
    const getAuthenticatedUser = vi.fn(async () => {
      throw { name: "GitBookAPIError", code: 500, errorMessage: "kaboom" };
    });
    const { server, tools } = captureServer();
    registerTools(server, ctxWith({ getAuthenticatedUser }));
    const res = await tools.get("gitbook_whoami")!.handler({});
    expect(res.isError).toBe(true);
    expect(res.content?.[0]).toMatchObject({ type: "text" });
    expect((res.content?.[0] as { text: string }).text).toMatch(/\[500 server\]/);
  });
});

describe("write tool handlers", () => {
  it("gitbook_create_change_request forwards args and returns the CR", async () => {
    const createChangeRequest = vi.fn(async () => ({ id: "cr1" }));
    const { server, tools } = captureServer();
    registerTools(server, ctxWith({ createChangeRequest }));
    const res = await tools
      .get("gitbook_create_change_request")!
      .handler({ spaceId: "s1", subject: "x" });
    expect(createChangeRequest).toHaveBeenCalledWith("s1", "x");
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toEqual({ id: "cr1" });
  });

  it("gitbook_import_content forwards args to the client", async () => {
    const importContent = vi.fn(async () => ({ id: "run1", status: "pending" }));
    const { server, tools } = captureServer();
    registerTools(server, ctxWith({ importContent }));
    const args = { orgId: "o1", spaceId: "s1", sourceUrl: "https://example.com/x" };
    const res = await tools.get("gitbook_import_content")!.handler(args);
    expect(importContent).toHaveBeenCalledWith(args);
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toEqual({ id: "run1", status: "pending" });
  });

  it("gitbook_merge_change_request merges and returns the revision result", async () => {
    const mergeChangeRequest = vi.fn(async () => ({ revision: "r1", result: "merge" }));
    const { server, tools } = captureServer();
    registerTools(server, ctxWith({ mergeChangeRequest }));
    const res = await tools
      .get("gitbook_merge_change_request")!
      .handler({ spaceId: "s1", changeRequestId: "cr1" });
    expect(mergeChangeRequest).toHaveBeenCalledWith("s1", "cr1");
    expect(res.structuredContent).toEqual({ revision: "r1", result: "merge" });
    expect(res.isError).toBeFalsy();
  });

  it("flags a merge that returns result:'conflicts' as isError (it did NOT publish)", async () => {
    const mergeChangeRequest = vi.fn(async () => ({ revision: "r1", result: "conflicts" }));
    const { server, tools } = captureServer();
    registerTools(server, ctxWith({ mergeChangeRequest }));
    const res = await tools
      .get("gitbook_merge_change_request")!
      .handler({ spaceId: "s1", changeRequestId: "cr1" });
    expect(res.isError).toBe(true);
    expect((res.content?.[0] as { text: string }).text).toMatch(/did NOT publish|conflicts/i);
    // The payload is still surfaced so the model can see the revision/state.
    expect(res.structuredContent).toEqual({ revision: "r1", result: "conflicts" });
  });

  it("surfaces a client write error as a clean isError result", async () => {
    const mergeChangeRequest = vi.fn(async () => {
      throw { name: "GitBookAPIError", code: 409, errorMessage: "already merged" };
    });
    const { server, tools } = captureServer();
    registerTools(server, ctxWith({ mergeChangeRequest }));
    const res = await tools
      .get("gitbook_merge_change_request")!
      .handler({ spaceId: "s1", changeRequestId: "cr1" });
    expect(res.isError).toBe(true);
    expect((res.content?.[0] as { text: string }).text).toMatch(/\[409 conflict\]/);
  });
});
