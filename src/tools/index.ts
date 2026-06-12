import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolContext } from "./shared.js";
import { registerReadTools } from "./read.js";
import { registerWriteTools } from "./write.js";

export type { ToolContext } from "./shared.js";

/**
 * Register all tools. Read tools are always available; the change-request write
 * tools are registered ONLY when not in read-only mode, so a read-only server
 * never advertises them in tools/list. Returns the registered tool names.
 */
export function registerTools(server: McpServer, ctx: ToolContext): string[] {
  const names = registerReadTools(server, ctx);
  if (!ctx.config.readOnly) {
    names.push(...registerWriteTools(server, ctx));
  } else {
    ctx.logger.info("read-only mode: write tools not registered");
  }
  return names;
}
