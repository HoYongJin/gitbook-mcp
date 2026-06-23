import { z } from "zod";
import { TOOLSET_KEYS, DEFAULT_TOOLSETS, type ToolsetKey } from "./tools/toolsets.js";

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
  /** Enabled toolsets (gating groups). Tools outside these are not registered. */
  readonly enabledToolsets: ReadonlySet<ToolsetKey>;
  /**
   * Allow NEW destructive operations (deletes, unpublish, admin removals) to
   * register. Off by default; the four legacy write tools (incl. merge) are
   * exempt and remain available under `!readOnly` alone for back-compat.
   */
  readonly allowDestructive: boolean;
  readonly transport: Transport;
  readonly http: {
    readonly host: string;
    readonly port: number;
    /** Optional bearer token required on the HTTP transport (undefined = none). */
    readonly authToken: string | undefined;
    /** Hard cap on concurrent MCP sessions; new initializes past it are rejected (503). */
    readonly maxSessions: number;
    /** Idle session time-to-live in ms; sessions idle longer are reaped. */
    readonly sessionIdleTtlMs: number;
    /** Absolute session lifetime in ms; sessions older than this are reaped regardless of activity. */
    readonly sessionMaxLifetimeMs: number;
    /** Trust X-Forwarded-* (set true only behind a trusted reverse proxy). */
    readonly trustProxy: boolean;
    /**
     * Extra entries appended to the DNS-rebinding Host allow-list, matched against
     * the full incoming `Host` header (e.g. "mcp.example.com" or "mcp.example.com:8080").
     * REQUIRED for proxied/non-loopback access: the derived list only covers the
     * bind host + loopback, so a public hostname must be added here or every
     * request is rejected with 403 "Invalid Host header".
     */
    readonly allowedHosts: readonly string[];
    /** Extra entries appended to the DNS-rebinding Origin allow-list (e.g. "https://mcp.example.com"). */
    readonly allowedOrigins: readonly string[];
    readonly rateLimit: {
      readonly windowMs: number;
      /** Max requests per window per client IP; 0 disables rate limiting. */
      readonly max: number;
    };
  };
  readonly logLevel: LogLevel;
  readonly request: {
    readonly timeoutMs: number;
    readonly maxRetries: number;
    /** Max concurrent outbound GitBook requests per instance (bounds initiation→headers, not body transfer). */
    readonly maxConcurrency: number;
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

/** Split a comma-separated env value into a trimmed, non-empty list. */
const csv = (v: string | undefined): string[] =>
  v
    ? v
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : [];

const EnvSchema = z.object({
  GITBOOK_TOKEN: z
    .string({ message: "GITBOOK_TOKEN is required" })
    .trim()
    // Floor matches redactSecret's >=6 guard (logger.ts) so EVERY accepted token
    // is always redactable — there is no length window where the literal token
    // would pass config yet be exempt from log/error scrubbing. Real GitBook
    // tokens are far longer (gb_api_… + 40+ chars), so this rejects nothing real.
    .min(6, "GITBOOK_TOKEN looks too short to be a valid GitBook token"),
  GITBOOK_ENDPOINT: z.string().url().default("https://api.gitbook.com"),
  GITBOOK_USER_AGENT: z.string().min(1).optional(),
  GITBOOK_READONLY: boolish.default(false),
  // CSV of toolset keys to enable, or "all". Empty/unset → DEFAULT_TOOLSETS.
  // Validated against TOOLSET_KEYS in resolveToolsets (unknown key → ConfigError).
  GITBOOK_TOOLSETS: z.string().optional(),
  GITBOOK_ALLOW_DESTRUCTIVE: boolish.default(false),
  GITBOOK_TRANSPORT: z.enum(["stdio", "http"]).default("stdio"),
  GITBOOK_HTTP_HOST: z.string().min(1).default("127.0.0.1"),
  GITBOOK_HTTP_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  GITBOOK_HTTP_AUTH_TOKEN: z.string().min(1).optional(),
  GITBOOK_HTTP_MAX_SESSIONS: z.coerce.number().int().min(1).max(100000).default(256),
  GITBOOK_HTTP_SESSION_TTL_MS: z.coerce.number().int().min(1000).max(86400000).default(300000),
  GITBOOK_HTTP_SESSION_MAX_LIFETIME_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(86400000)
    .default(3600000),
  GITBOOK_HTTP_TRUST_PROXY: boolish.default(false),
  GITBOOK_HTTP_ALLOWED_HOSTS: z.string().optional(),
  GITBOOK_HTTP_ALLOWED_ORIGINS: z.string().optional(),
  GITBOOK_HTTP_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
  GITBOOK_HTTP_RATE_LIMIT_MAX: z.coerce.number().int().min(0).max(1000000).default(120),
  GITBOOK_LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  GITBOOK_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
  GITBOOK_MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(5),
  GITBOOK_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(256).default(8),
});

/**
 * Resolve the enabled toolset set from env + CLI. Empty/unset → DEFAULT_TOOLSETS
 * (back-compat); `all` → every key; any unknown key fails closed with a
 * ConfigError (a typo must never silently widen or empty the surface).
 */
function resolveToolsets(
  raw: string | undefined,
  cli: string | undefined,
): ReadonlySet<ToolsetKey> {
  const tokens = [...csv(raw), ...csv(cli)];
  if (tokens.length === 0) return new Set(DEFAULT_TOOLSETS);
  if (tokens.includes("all")) return new Set(TOOLSET_KEYS);
  const known = new Set<string>(TOOLSET_KEYS);
  const bad = tokens.filter((t) => !known.has(t));
  if (bad.length > 0) {
    throw new ConfigError(
      `Unknown GITBOOK_TOOLSETS value(s): ${bad.join(", ")}. ` +
        `Valid: ${TOOLSET_KEYS.join(", ")}, all.`,
    );
  }
  return new Set(tokens as ToolsetKey[]);
}

/** CLI flags that override env (transport selection + read-only safety + toolsets). */
function parseArgvOverrides(argv: readonly string[]): {
  transport?: Transport;
  readOnly?: boolean;
  port?: number;
  toolsets?: string;
  allowDestructive?: boolean;
} {
  const out: {
    transport?: Transport;
    readOnly?: boolean;
    port?: number;
    toolsets?: string;
    allowDestructive?: boolean;
  } = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--http") out.transport = "http";
    else if (a === "--stdio") out.transport = "stdio";
    else if (a === "--read-only" || a === "--readonly") out.readOnly = true;
    else if (a === "--allow-destructive") out.allowDestructive = true;
    else if (a === "--toolsets") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new ConfigError("--toolsets requires a comma-separated value (or 'all')");
      }
      out.toolsets = next;
      i++;
    } else if (a === "--port") {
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
    enabledToolsets: resolveToolsets(e.GITBOOK_TOOLSETS, overrides.toolsets),
    allowDestructive: overrides.allowDestructive ?? e.GITBOOK_ALLOW_DESTRUCTIVE,
    transport: overrides.transport ?? e.GITBOOK_TRANSPORT,
    http: Object.freeze({
      host: e.GITBOOK_HTTP_HOST,
      port: overrides.port ?? e.GITBOOK_HTTP_PORT,
      authToken: e.GITBOOK_HTTP_AUTH_TOKEN,
      maxSessions: e.GITBOOK_HTTP_MAX_SESSIONS,
      sessionIdleTtlMs: e.GITBOOK_HTTP_SESSION_TTL_MS,
      sessionMaxLifetimeMs: e.GITBOOK_HTTP_SESSION_MAX_LIFETIME_MS,
      trustProxy: e.GITBOOK_HTTP_TRUST_PROXY,
      allowedHosts: Object.freeze(csv(e.GITBOOK_HTTP_ALLOWED_HOSTS)),
      allowedOrigins: Object.freeze(csv(e.GITBOOK_HTTP_ALLOWED_ORIGINS)),
      rateLimit: Object.freeze({
        windowMs: e.GITBOOK_HTTP_RATE_LIMIT_WINDOW_MS,
        max: e.GITBOOK_HTTP_RATE_LIMIT_MAX,
      }),
    }),
    logLevel: e.GITBOOK_LOG_LEVEL,
    request: Object.freeze({
      timeoutMs: e.GITBOOK_TIMEOUT_MS,
      maxRetries: e.GITBOOK_MAX_RETRIES,
      maxConcurrency: e.GITBOOK_MAX_CONCURRENCY,
    }),
  });
}
