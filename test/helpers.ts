import { loadConfig, type Config } from "../src/config.js";
import type { Logger } from "../src/logger.js";
import type { GitBookClient } from "../src/gitbook/client.js";

/** A Config built from a fake env (token defaulted) for tests. */
export function makeConfig(env: Record<string, string> = {}, argv: string[] = []): Config {
  return loadConfig({ GITBOOK_TOKEN: "test-token-1234567890", ...env }, argv);
}

/** A silent logger that records nothing (tests assert behavior, not logs). */
export function makeLogger(): Logger {
  const noop = (): void => {};
  const logger: Logger = {
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    child: () => logger,
  };
  return logger;
}

/** A GitBookClient whose methods are stubbed; cast so tests can inject it. */
export function makeMockClient(overrides: Partial<GitBookClient> = {}): GitBookClient {
  return overrides as unknown as GitBookClient;
}
