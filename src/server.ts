#!/usr/bin/env node
/**
 * gitbook-mcp — a minimal Model Context Protocol server wrapping the official
 * @gitbook/api client. Read-rich + change-request write workflow.
 *
 * Transport: stdio only (local). The GitBook token has ACCOUNT-WIDE privileges,
 * so this process must never be exposed over HTTP. Token is read from the
 * GITBOOK_TOKEN env var and never logged.
 *
 * Surfaces are pinned to @gitbook/api 0.183.0 (verified against its .d.ts):
 *   read  : user.getAuthenticatedUser, orgs.listOrganizationsForAuthenticatedUser,
 *           orgs.listSpacesInOrganizationById, spaces.getSpaceById,
 *           spaces.listPages, spaces.getPageById (format=markdown|document),
 *           orgs.searchOrganizationContent / spaces.searchSpaceContent
 *   write : spaces.createChangeRequest, spaces.postCommentInChangeRequest,
 *           orgs.startImportRun (the content-write primitive), spaces.mergeChangeRequest
 *
 * GitBook has NO fine-grained "edit this page body" REST primitive — content
 * authoring goes through change-request + content import (website/file, AI-
 * enhanced) or Git Sync. See README for the honest limitation.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { GitBookAPI } from "@gitbook/api";
import { z } from "zod";

const TOKEN = process.env.GITBOOK_TOKEN;
if (!TOKEN) {
  // stderr, never stdout (stdout is the MCP JSON-RPC channel).
  console.error("[gitbook-mcp] FATAL: GITBOOK_TOKEN env var is required.");
  process.exit(1);
}

// NOTE: @gitbook/api 0.183.0 ships a broken type re-export — `GitBookAPI extends
// Api<…>` but the package's `.d.ts` export graph does not surface `Api`'s
// namespace members (`user`/`spaces`/`orgs`/`org`), so TS sees none of them
// (reproduced on TS 5.7 and 6.0). The runtime objects are correct (verified).
// We cast through a thin facade typing only the methods this server calls.
// Each method returns `{ data }` (the unwrapped HttpResponse used by `call`).
type Resp<T = unknown> = Promise<{ data: T }>;
interface GitBookSurface {
  user: { getAuthenticatedUser(): Resp };
  orgs: {
    listOrganizationsForAuthenticatedUser(q?: Record<string, unknown>): Resp;
    listSpacesInOrganizationById(orgId: string, q?: Record<string, unknown>): Resp;
    searchOrganizationContent(orgId: string, q: { query: string; limit?: number }): Resp;
  };
  // Import runs live under the SINGULAR `org` namespace (not `orgs`).
  org: {
    startImportRun(
      orgId: string,
      data: {
        source: { type: "website"; url: URL };
        target: { space: string; changeRequest?: string; page?: string };
        enhance?: boolean;
      },
    ): Resp;
  };
  spaces: {
    getSpaceById(spaceId: string): Resp;
    listPages(spaceId: string): Resp;
    getPageById(spaceId: string, pageId: string, q?: { format?: "markdown" | "document" }): Resp;
    searchSpaceContent(spaceId: string, q: { query: string; limit?: number }): Resp;
    createChangeRequest(spaceId: string, data: { subject?: string }): Resp;
    postCommentInChangeRequest(spaceId: string, crId: string, data: { body: { markdown: string }; page?: string }): Resp;
    mergeChangeRequest(spaceId: string, crId: string): Resp;
  };
}

const client = new GitBookAPI({
  authToken: TOKEN,
  endpoint: process.env.GITBOOK_ENDPOINT, // defaults to https://api.gitbook.com
}) as unknown as GitBookSurface;

// ── result helpers ──────────────────────────────────────────────────────────
type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

function ok(data: unknown): ToolResult {
  const text =
    typeof data === "string" ? data : JSON.stringify(data, null, 2);
  return { content: [{ type: "text", text }] };
}

function fail(err: unknown): ToolResult {
  // GitBookAPIError carries a message + optional structured error body.
  const anyErr = err as { message?: string; code?: number; errors?: unknown };
  const parts: string[] = [];
  parts.push(anyErr?.message ?? String(err));
  if (anyErr?.code) parts.push(`(http ${anyErr.code})`);
  if (anyErr?.errors) parts.push(JSON.stringify(anyErr.errors));
  return { content: [{ type: "text", text: `GitBook error: ${parts.join(" ")}` }], isError: true };
}

/** Run a GitBook client call, unwrap `.data`, and convert throws into tool errors. */
async function call<T>(fn: () => Promise<{ data: T }>): Promise<ToolResult> {
  try {
    const res = await fn();
    return ok(res.data);
  } catch (e) {
    return fail(e);
  }
}

const server = new McpServer({ name: "gitbook-mcp", version: "0.1.0" });

const RO = { readOnlyHint: true, openWorldHint: true } as const;
const RW = { readOnlyHint: false, openWorldHint: true } as const;

// ── READ tools ──────────────────────────────────────────────────────────────

server.registerTool(
  "gitbook_whoami",
  {
    title: "Get authenticated user",
    description: "Return the GitBook user the token authenticates as (id, name, email).",
    inputSchema: {},
    annotations: RO,
  },
  async () => call(() => client.user.getAuthenticatedUser()),
);

server.registerTool(
  "gitbook_list_orgs",
  {
    title: "List organizations",
    description: "List organizations the authenticated user can access. Use the returned org id with the other tools.",
    inputSchema: {
      limit: z.number().int().min(1).max(1000).optional().describe("Results per page (default 50)."),
    },
    annotations: RO,
  },
  async ({ limit }) =>
    call(() => client.orgs.listOrganizationsForAuthenticatedUser({ limit: limit ?? 50 })),
);

server.registerTool(
  "gitbook_list_spaces",
  {
    title: "List spaces in an organization",
    description: "List the spaces inside an organization. Get orgId from gitbook_list_orgs.",
    inputSchema: {
      orgId: z.string().describe("Organization id."),
      limit: z.number().int().min(1).max(1000).optional().describe("Results per page (default 50)."),
    },
    annotations: RO,
  },
  async ({ orgId, limit }) =>
    call(() => client.orgs.listSpacesInOrganizationById(orgId, { limit: limit ?? 50 })),
);

server.registerTool(
  "gitbook_get_space",
  {
    title: "Get a space",
    description: "Fetch a single space by id (title, visibility, urls, default revision).",
    inputSchema: { spaceId: z.string().describe("Space id.") },
    annotations: RO,
  },
  async ({ spaceId }) => call(() => client.spaces.getSpaceById(spaceId)),
);

server.registerTool(
  "gitbook_list_pages",
  {
    title: "List pages in a space",
    description: "List the page tree of a space's current revision (page ids, titles, paths).",
    inputSchema: { spaceId: z.string().describe("Space id.") },
    annotations: RO,
  },
  async ({ spaceId }) => call(() => client.spaces.listPages(spaceId)),
);

server.registerTool(
  "gitbook_get_page",
  {
    title: "Get a page's content",
    description:
      "Read a page by id. format='markdown' returns rendered markdown (best for reading); format='document' returns GitBook's structured Document JSON.",
    inputSchema: {
      spaceId: z.string().describe("Space id."),
      pageId: z.string().describe("Page id (from gitbook_list_pages)."),
      format: z.enum(["markdown", "document"]).optional().describe("Output format (default markdown)."),
    },
    annotations: RO,
  },
  async ({ spaceId, pageId, format }) =>
    call(() => client.spaces.getPageById(spaceId, pageId, { format: format ?? "markdown" })),
);

server.registerTool(
  "gitbook_search",
  {
    title: "Search content",
    description:
      "Full-text search across GitBook content. Provide orgId to search an organization, or spaceId to search a single space.",
    inputSchema: {
      query: z.string().max(512).describe("Search query."),
      orgId: z.string().optional().describe("Organization id (search org-wide)."),
      spaceId: z.string().optional().describe("Space id (search one space)."),
      limit: z.number().int().min(1).max(1000).optional().describe("Max results (default 20)."),
    },
    annotations: RO,
  },
  async ({ query, orgId, spaceId, limit }) => {
    if (!orgId && !spaceId) return fail(new Error("Provide either orgId or spaceId."));
    const l = limit ?? 20;
    return spaceId
      ? call(() => client.spaces.searchSpaceContent(spaceId, { query, limit: l }))
      : call(() => client.orgs.searchOrganizationContent(orgId!, { query, limit: l }));
  },
);

// ── WRITE tools (change-request lifecycle) ───────────────────────────────────

server.registerTool(
  "gitbook_create_change_request",
  {
    title: "Open a change request",
    description:
      "Create a change request (draft branch) on a space. Returns the change request id to target with gitbook_import_content / gitbook_comment_change_request, then gitbook_merge_change_request to publish.",
    inputSchema: {
      spaceId: z.string().describe("Space id."),
      subject: z.string().optional().describe("Title/subject of the change request."),
    },
    annotations: RW,
  },
  async ({ spaceId, subject }) =>
    call(() => client.spaces.createChangeRequest(spaceId, subject ? { subject } : {})),
);

server.registerTool(
  "gitbook_import_content",
  {
    title: "Import content into a change request",
    description:
      "GitBook's content-write primitive: import a web page (sourceUrl) into a space — scoped to a change request (and optionally a target page), AI-enhanced by default. There is NO direct 'set page body' API; this is the supported write path. Review the change request in GitBook, then gitbook_merge_change_request to publish.",
    inputSchema: {
      orgId: z.string().describe("Organization id that owns the space."),
      spaceId: z.string().describe("Target space id."),
      sourceUrl: z.string().url().describe("Public URL of the page to import as content."),
      changeRequestId: z
        .string()
        .optional()
        .describe("Target change request id (recommended — keeps the import out of the live branch)."),
      pageId: z.string().optional().describe("Target page id to import into (optional)."),
      enhance: z.boolean().optional().describe("AI-enhance the imported content (default true)."),
    },
    annotations: RW,
  },
  async ({ orgId, spaceId, sourceUrl, changeRequestId, pageId, enhance }) =>
    call(() =>
      client.org.startImportRun(orgId, {
        source: { type: "website", url: new URL(sourceUrl) },
        target: { space: spaceId, changeRequest: changeRequestId, page: pageId },
        enhance: enhance ?? true,
      }),
    ),
);

server.registerTool(
  "gitbook_comment_change_request",
  {
    title: "Comment on a change request",
    description: "Post a comment on a change request (review feedback / notes).",
    inputSchema: {
      spaceId: z.string().describe("Space id."),
      changeRequestId: z.string().describe("Change request id."),
      body: z.string().describe("Comment text (markdown)."),
    },
    annotations: RW,
  },
  async ({ spaceId, changeRequestId, body }) =>
    // PostCommentSchema.body is a GitBook `Document`, whose `MarkdownDocument`
    // variant is simply `{ markdown: string }` — so plain text needs no
    // structured-block construction.
    call(() =>
      client.spaces.postCommentInChangeRequest(spaceId, changeRequestId, {
        body: { markdown: body },
      }),
    ),
);

server.registerTool(
  "gitbook_merge_change_request",
  {
    title: "Merge (publish) a change request",
    description:
      "Publish a change request into the live space. THIS IS DESTRUCTIVE — it changes the live published docs. Only call after the change request has been reviewed.",
    inputSchema: {
      spaceId: z.string().describe("Space id."),
      changeRequestId: z.string().describe("Change request id to merge."),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  },
  async ({ spaceId, changeRequestId }) =>
    call(() => client.spaces.mergeChangeRequest(spaceId, changeRequestId)),
);

// ── boot ─────────────────────────────────────────────────────────────────────
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[gitbook-mcp] ready (stdio).");
}

main().catch((e) => {
  console.error("[gitbook-mcp] fatal:", e);
  process.exit(1);
});
