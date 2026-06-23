import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  type ToolContext,
  jsonResult,
  errorResult,
  guard,
  READ_ANNOTATIONS,
  ToolInputError,
} from "./shared.js";

const limit = z
  .number()
  .int()
  .min(1)
  .max(1000)
  .optional()
  .describe("Max results to return (server caps apply).");
const cursor = z
  .string()
  .optional()
  .describe("Pagination cursor from a previous call's nextCursor.");

/** Register the read-only GitBook tools. Returns the registered tool names. */
export function registerReadTools(server: McpServer, ctx: ToolContext): string[] {
  server.registerTool(
    "gitbook_whoami",
    {
      title: "Get authenticated user",
      description:
        "Return the GitBook user the configured token authenticates as (id, name, email).",
      inputSchema: {},
      annotations: READ_ANNOTATIONS,
    },
    guard(ctx, "gitbook_whoami", async () => jsonResult(await ctx.gitbook.getAuthenticatedUser())),
  );

  server.registerTool(
    "gitbook_list_orgs",
    {
      title: "List organizations",
      description:
        "List organizations the authenticated user can access. Use the returned id as orgId for other tools.",
      inputSchema: { limit, cursor },
      annotations: READ_ANNOTATIONS,
    },
    guard(ctx, "gitbook_list_orgs", async ({ limit, cursor }) =>
      jsonResult(await ctx.gitbook.listOrganizations({ limit, cursor })),
    ),
  );

  server.registerTool(
    "gitbook_list_spaces",
    {
      title: "List spaces in an organization",
      description: "List the spaces inside an organization. Get orgId from gitbook_list_orgs.",
      inputSchema: { orgId: z.string().describe("Organization id."), limit, cursor },
      annotations: READ_ANNOTATIONS,
    },
    guard(ctx, "gitbook_list_spaces", async ({ orgId, limit, cursor }) =>
      jsonResult(await ctx.gitbook.listSpaces(orgId, { limit, cursor })),
    ),
  );

  server.registerTool(
    "gitbook_get_space",
    {
      title: "Get a space",
      description: "Fetch a single space by id (title, visibility, urls, default revision).",
      inputSchema: { spaceId: z.string().describe("Space id.") },
      annotations: READ_ANNOTATIONS,
    },
    guard(ctx, "gitbook_get_space", async ({ spaceId }) =>
      jsonResult(await ctx.gitbook.getSpace(spaceId)),
    ),
  );

  server.registerTool(
    "gitbook_list_pages",
    {
      title: "List pages in a space",
      description:
        "List the page tree of a space's current revision (page ids, titles, paths). Not paginated.",
      inputSchema: { spaceId: z.string().describe("Space id.") },
      annotations: READ_ANNOTATIONS,
    },
    guard(ctx, "gitbook_list_pages", async ({ spaceId }) =>
      jsonResult({ pages: await ctx.gitbook.listPages(spaceId) }),
    ),
  );

  server.registerTool(
    "gitbook_get_page",
    {
      title: "Get a page's content",
      description:
        "Read a page by id. format='markdown' (default) returns rendered markdown; format='document' returns GitBook's structured Document JSON.",
      inputSchema: {
        spaceId: z.string().describe("Space id."),
        pageId: z.string().describe("Page id (from gitbook_list_pages)."),
        format: z
          .enum(["markdown", "document"])
          .optional()
          .describe("Output format (default markdown)."),
      },
      annotations: READ_ANNOTATIONS,
    },
    guard(ctx, "gitbook_get_page", async ({ spaceId, pageId, format }) =>
      jsonResult(await ctx.gitbook.getPage(spaceId, pageId, format ?? "markdown")),
    ),
  );

  server.registerTool(
    "gitbook_search",
    {
      title: "Search content",
      description:
        "Full-text search. Provide orgId to search an organization, or spaceId to search a single space (exactly one is required).",
      inputSchema: {
        query: z.string().min(1).max(512).describe("Search query."),
        orgId: z.string().optional().describe("Organization id (search org-wide)."),
        spaceId: z.string().optional().describe("Space id (search one space)."),
        limit,
        cursor,
      },
      annotations: READ_ANNOTATIONS,
    },
    guard(ctx, "gitbook_search", async ({ query, orgId, spaceId, limit, cursor }) => {
      if (!orgId && !spaceId) {
        return errorResult(
          new ToolInputError("Provide either orgId or spaceId."),
          ctx.config.token,
        );
      }
      if (orgId && spaceId) {
        return errorResult(
          new ToolInputError("Provide only one of orgId or spaceId, not both."),
          ctx.config.token,
        );
      }
      const page = spaceId
        ? await ctx.gitbook.searchSpace(spaceId, query, { limit, cursor })
        : await ctx.gitbook.searchOrganization(orgId!, query, { limit, cursor });
      return jsonResult(page);
    }),
  );

  return [
    "gitbook_whoami",
    "gitbook_list_orgs",
    "gitbook_list_spaces",
    "gitbook_get_space",
    "gitbook_list_pages",
    "gitbook_get_page",
    "gitbook_search",
  ];
}
