import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ReadResourceResult } from "@modelcontextprotocol/sdk/types.js";
import type { ToolContext } from "./tools/shared.js";
import { redactSecret } from "./logger.js";
import { describeError } from "./gitbook/errors.js";
import { runWithRequestContext } from "./request-context.js";
import { metrics } from "./metrics.js";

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
    // Wrapped with the same discipline as guard() for tools: a request-correlation
    // scope (so the fetch/retry log lines share an id), metrics, and — critically —
    // error classification + token redaction. The SDK surfaces a thrown error's
    // `.message` verbatim to the client, so we must never let a raw, unredacted
    // error escape this path the way the tool path is protected by errorResult().
    async (uri, variables): Promise<ReadResourceResult> =>
      runWithRequestContext(
        { requestId: randomUUID(), tool: "resource:gitbook-page" },
        async () => {
          metrics.inc("gitbook_resource_reads_total");
          try {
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
                {
                  uri: uri.href,
                  mimeType: "application/json",
                  text: JSON.stringify(page, null, 2),
                },
              ],
            };
          } catch (err) {
            metrics.inc("gitbook_resource_errors_total");
            ctx.logger.error("resource read failed", { error: describeError(err) });
            // Re-throw a classified, token-redacted message (the SDK sends only
            // `.message`/`.code`/`.data` to the client, never `.cause`) — same
            // guarantee as errorResult() for tools. The raw `err` is kept as `cause`
            // for server-side debugging; it never leaves the process.
            throw new Error(redactSecret(describeError(err), ctx.config.token), { cause: err });
          }
        },
      ),
  );
}
