import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ReadResourceResult } from "@modelcontextprotocol/sdk/types.js";
import type { ToolContext } from "./tools/shared.js";

/**
 * Expose GitBook pages as MCP resources addressable by `gitbook://{spaceId}/{pageId}`,
 * so clients can attach a specific page as context. Enumeration (`list`) is left
 * undefined — listing every page across every space would be unbounded; pages are
 * read by their known URI (e.g. surfaced from gitbook_list_pages / gitbook_search).
 */
export function registerResources(server: McpServer, ctx: ToolContext): void {
  server.registerResource(
    "gitbook-page",
    new ResourceTemplate("gitbook://{spaceId}/{pageId}", { list: undefined }),
    {
      title: "GitBook page",
      description: "A GitBook page rendered as markdown.",
      mimeType: "text/markdown",
    },
    async (uri, variables): Promise<ReadResourceResult> => {
      const spaceId = String(variables.spaceId);
      const pageId = String(variables.pageId);
      const page = await ctx.gitbook.getPage(spaceId, pageId, "markdown");

      // format=markdown surfaces a `markdown` string on the page payload; fall
      // back to the structured JSON if it is absent.
      const md = (page as { markdown?: unknown }).markdown;
      if (typeof md === "string") {
        return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: md }] };
      }
      return {
        contents: [
          { uri: uri.href, mimeType: "application/json", text: JSON.stringify(page, null, 2) },
        ],
      };
    },
  );
}
