import { z } from "zod";

/**
 * Centralized, validated configuration. Read `process.env` (and a few CLI
 * flags) EXACTLY ONCE, here, into a frozen typed object. Nothing else in the
 * codebase should touch `process.env`.
 *
 * Security: the GitBook token is accepted ONLY via the environment, never a
 * CLI argument — process arguments leak through `ps`, `/proc`, and shell
 * history. (GitHub's and Notion's official MCP servers do the same.)
 */

export type Transport = "stdio" | "http";
export type LogLevel = "debug" | "info" | "warn" | "error";

export interface Config {
  readonly token: string;
  readonly endpoint: string;
  readonly userAgent: string;
  readonly readOnly: boolean;
  readonly transport: Transport;
  readonly http: {
    readonly host: string;
    readonly port: number;
    /** Optional bearer token required on the HTTP transport (undefined = none). */
    readonly authToken: string | undefined;
  };
  readonly logLevel: LogLevel;
  readonly request: {
    readonly timeoutMs: number;
    readonly maxRetries: number;
    /** Safety cap on auto-pagination loops. */
    readonly maxPages: number;
  };
}

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

/** Coerce common truthy/falsy env strings to a boolean. */
const boolish = z.union([z.boolean(), z.string()]).transform((v) => {
  if (typeof v === "boolean") return v;
  return ["1", "true", "yes", "on"].includes(v.trim().toLowerCase());
});

const EnvSchema = z.object({
  GITBOOK_TOKEN: z
    .string({ message: "GITBOOK_TOKEN is required" })
    .trim()
    .min(1, "GITBOOK_TOKEN must not be empty"),
  GITBOOK_ENDPOINT: z.string().url().default("https://api.gitbook.com"),
  GITBOOK_USER_AGENT: z.string().min(1).optional(),
  GITBOOK_READONLY: boolish.default(false),
  GITBOOK_TRANSPORT: z.enum(["stdio", "http"]).default("stdio"),
  GITBOOK_HTTP_HOST: z.string().min(1).default("127.0.0.1"),
  GITBOOK_HTTP_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  GITBOOK_HTTP_AUTH_TOKEN: z.string().min(1).optional(),
  GITBOOK_LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  GITBOOK_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
  GITBOOK_MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(5),
  GITBOOK_MAX_PAGES: z.coerce.number().int().min(1).max(1000).default(20),
});

/** CLI flags that override env (transport selection + read-only safety). */
function parseArgvOverrides(argv: readonly string[]): {
  transport?: Transport;
  readOnly?: boolean;
  port?: number;
} {
  const out: { transport?: Transport; readOnly?: boolean; port?: number } = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--http") out.transport = "http";
    else if (a === "--stdio") out.transport = "stdio";
    else if (a === "--read-only" || a === "--readonly") out.readOnly = true;
    else if (a === "--port") {
      const next = argv[i + 1];
      const n = next ? Number(next) : NaN;
      if (Number.isInteger(n) && n >= 1 && n <= 65535) {
        out.port = n;
        i++;
      } else {
        throw new ConfigError(`--port requires an integer 1-65535 (got "${next ?? ""}")`);
      }
    }
  }
  return out;
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv.slice(2),
): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    throw new ConfigError(`Invalid configuration:\n${issues}`);
  }
  const e = parsed.data;
  const overrides = parseArgvOverrides(argv);

  return Object.freeze({
    token: e.GITBOOK_TOKEN,
    endpoint: e.GITBOOK_ENDPOINT,
    userAgent: e.GITBOOK_USER_AGENT ?? `gitbook-mcp`,
    readOnly: overrides.readOnly ?? e.GITBOOK_READONLY,
    transport: overrides.transport ?? e.GITBOOK_TRANSPORT,
    http: Object.freeze({
      host: e.GITBOOK_HTTP_HOST,
      port: overrides.port ?? e.GITBOOK_HTTP_PORT,
      authToken: e.GITBOOK_HTTP_AUTH_TOKEN,
    }),
    logLevel: e.GITBOOK_LOG_LEVEL,
    request: Object.freeze({
      timeoutMs: e.GITBOOK_TIMEOUT_MS,
      maxRetries: e.GITBOOK_MAX_RETRIES,
      maxPages: e.GITBOOK_MAX_PAGES,
    }),
  });
}
