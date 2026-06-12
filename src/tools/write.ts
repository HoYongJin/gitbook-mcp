import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  type ToolContext,
  jsonResult,
  guard,
  WRITE_ANNOTATIONS,
  DESTRUCTIVE_ANNOTATIONS,
} from "./shared.js";

/**
 * Register the change-request write tools. Only call this when NOT in read-only
 * mode — gating registration (rather than rejecting at call time) keeps the
 * write tools out of tools/list entirely. Returns the registered tool names.
 */
export function registerWriteTools(server: McpServer, ctx: ToolContext): string[] {
  server.registerTool(
    "gitbook_create_change_request",
    {
      title: "Open a change request",
      description:
        "Create a change request (draft branch) on a space. Returns its id to target with gitbook_import_content / gitbook_comment_change_request, then gitbook_merge_change_request to publish.",
      inputSchema: {
        spaceId: z.string().describe("Space id."),
        subject: z.string().optional().describe("Title/subject of the change request."),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    guard(ctx, "gitbook_create_change_request", async ({ spaceId, subject }) =>
      jsonResult(await ctx.gitbook.createChangeRequest(spaceId, subject)),
    ),
  );

  server.registerTool(
    "gitbook_import_content",
    {
      title: "Import content into a change request",
      description:
        "GitBook's content-write primitive: import a public web page (sourceUrl) into a space — scoped to a change request (and optionally a page), AI-enhanced by default. There is NO direct 'set page body' API; this is the supported write path. The import is asynchronous (returns a run id + status); review in GitBook, then gitbook_merge_change_request to publish.",
      inputSchema: {
        orgId: z.string().describe("Organization id that owns the space."),
        spaceId: z.string().describe("Target space id."),
        sourceUrl: z.string().url().describe("Public URL of the page to import as content."),
        changeRequestId: z
          .string()
          .optional()
          .describe(
            "Target change request id (recommended — keeps the import off the live branch).",
          ),
        pageId: z.string().optional().describe("Target page id to import into (optional)."),
        enhance: z.boolean().optional().describe("AI-enhance the imported content (default true)."),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    guard(ctx, "gitbook_import_content", async (args) =>
      jsonResult(await ctx.gitbook.importContent(args)),
    ),
  );

  server.registerTool(
    "gitbook_comment_change_request",
    {
      title: "Comment on a change request",
      description: "Post a markdown comment on a change request (review feedback / notes).",
      inputSchema: {
        spaceId: z.string().describe("Space id."),
        changeRequestId: z.string().describe("Change request id."),
        body: z.string().min(1).describe("Comment text (markdown)."),
        page: z.string().optional().describe("Page id to attach the comment to (optional)."),
      },
      annotations: WRITE_ANNOTATIONS,
    },
    guard(ctx, "gitbook_comment_change_request", async ({ spaceId, changeRequestId, body, page }) =>
      jsonResult(await ctx.gitbook.commentOnChangeRequest(spaceId, changeRequestId, body, page)),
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
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    guard(ctx, "gitbook_merge_change_request", async ({ spaceId, changeRequestId }) =>
      jsonResult(await ctx.gitbook.mergeChangeRequest(spaceId, changeRequestId)),
    ),
  );

  return [
    "gitbook_create_change_request",
    "gitbook_import_content",
    "gitbook_comment_change_request",
    "gitbook_merge_change_request",
  ];
}
