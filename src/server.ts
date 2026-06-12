import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "./config.js";
import type { Logger } from "./logger.js";
import { GitBookClient } from "./gitbook/client.js";
import { registerTools } from "./tools/index.js";
import { registerResources } from "./resources.js";
import { SERVER_NAME, SERVER_VERSION } from "./version.js";

export interface CreatedServer {
  readonly server: McpServer;
  readonly registeredTools: string[];
}

const INSTRUCTIONS = [
  "GitBook access. Read flow: gitbook_list_orgs → gitbook_list_spaces(orgId) →",
  "gitbook_list_pages(spaceId) → gitbook_get_page(spaceId,pageId). Search with",
  "gitbook_search (give orgId OR spaceId). Pages are also readable as resources",
  "at gitbook://{spaceId}/{pageId}.",
  "Write flow (when not read-only): gitbook_create_change_request →",
  "gitbook_import_content (import a URL into that change request) → review in",
  "GitBook → gitbook_merge_change_request to publish. There is no direct",
  "page-body edit; content is written via change-request + import.",
].join(" ");

/**
 * Build a fresh MCP server wired to a GitBook client. One instance per stdio
 * process, or one per HTTP session. Pass a `gitbook` client to inject a mock
 * in tests.
 */
export function createServer(
  config: Config,
  logger: Logger,
  gitbook?: GitBookClient,
): CreatedServer {
  const client = gitbook ?? new GitBookClient(config, logger);
  const ctx = { gitbook: client, logger, config };

  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION, title: "GitBook MCP" },
    // tools/resources capabilities are auto-enabled by register*(); we don't
    // advertise `logging` because diagnostics go to stderr, not MCP notifications.
    { instructions: INSTRUCTIONS },
  );

  const registeredTools = registerTools(server, ctx);
  registerResources(server, ctx);

  return { server, registeredTools };
}
