import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Config } from "../config.js";
import type { Logger } from "../logger.js";
import { createServer } from "../server.js";

export interface RunningTransport {
  close(): Promise<void>;
}

/** Connect a single MCP server over stdio. */
export async function runStdio(config: Config, logger: Logger): Promise<RunningTransport> {
  const { server, registeredTools } = createServer(config, logger);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.info("listening on stdio", {
    tools: registeredTools.length,
    readOnly: config.readOnly,
  });
  return {
    close: async () => {
      await server.close();
    },
  };
}
