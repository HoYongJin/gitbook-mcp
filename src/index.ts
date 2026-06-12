#!/usr/bin/env node
import { type Config, ConfigError, loadConfig } from "./config.js";
import { createLogger } from "./logger.js";
import { runStdio, type RunningTransport } from "./transports/stdio.js";
import { runHttp } from "./transports/http.js";
import { SERVER_NAME, SERVER_VERSION } from "./version.js";

function getConfig(): Config {
  try {
    return loadConfig();
  } catch (err) {
    const msg = err instanceof ConfigError ? err.message : String(err);
    process.stderr.write(`[gitbook-mcp] ${msg}\n`);
    process.exit(1);
  }
}

async function main(): Promise<void> {
  const config = getConfig();
  const logger = createLogger({ level: config.logLevel, redactSecret: config.token });
  logger.info("starting", {
    name: SERVER_NAME,
    version: SERVER_VERSION,
    transport: config.transport,
    readOnly: config.readOnly,
  });

  const running: RunningTransport =
    config.transport === "http" ? await runHttp(config, logger) : await runStdio(config, logger);

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("shutting down", { signal });
    try {
      // Bound the close so a stuck transport still lets the process exit.
      await Promise.race([
        running.close(),
        new Promise<void>((resolve) => setTimeout(resolve, 5000)),
      ]);
    } catch (err) {
      logger.error("shutdown error", { error: err instanceof Error ? err.message : String(err) });
    }
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  // Last-resort diagnostics so a long-running server never dies silently.
  process.on("unhandledRejection", (reason) => {
    logger.error("unhandledRejection", {
      error: reason instanceof Error ? (reason.stack ?? reason.message) : String(reason),
    });
  });
  process.on("uncaughtException", (err) => {
    logger.error("uncaughtException", { error: err.stack ?? err.message });
    process.exit(1);
  });
}

main().catch((err: unknown) => {
  process.stderr.write(
    `[gitbook-mcp] fatal: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  );
  process.exit(1);
});
