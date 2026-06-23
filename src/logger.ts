import type { LogLevel } from "./config.js";
import { getRequestContext } from "./request-context.js";

/**
 * Minimal structured logger. Writes one JSON object per line to STDERR.
 *
 * stderr is mandatory: in stdio transport, stdout carries the JSON-RPC frames,
 * so any stray stdout write corrupts the protocol. We therefore never use
 * `console.log` anywhere in this server.
 *
 * Secrets are redacted: the configured token's literal value is scrubbed from
 * every emitted string, and any field whose key looks secret is masked.
 */

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const SECRET_KEY = /(token|authorization|auth|secret|password|apikey|api_key)/i;

export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  child(bindings: LogFields): Logger;
}

/**
 * Scrub a literal secret (the token) out of a string. Shared with the tool/error
 * path. The >=6 floor avoids masking trivially-short substrings; config enforces
 * the same minimum on GITBOOK_TOKEN so an accepted token is never below it.
 */
export function redactSecret(value: string, secret: string | undefined): string {
  if (secret && secret.length >= 6 && value.includes(secret)) {
    return value.split(secret).join("[REDACTED]");
  }
  return value;
}

function maskSecrets(value: unknown, literalSecret: string | undefined): unknown {
  if (typeof value === "string") {
    return redactSecret(value, literalSecret);
  }
  if (Array.isArray(value)) return value.map((v) => maskSecrets(v, literalSecret));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) ? "[REDACTED]" : maskSecrets(v, literalSecret);
    }
    return out;
  }
  return value;
}

class StderrLogger implements Logger {
  constructor(
    private readonly minLevel: LogLevel,
    private readonly literalSecret: string | undefined,
    private readonly bindings: LogFields = {},
  ) {}

  private emit(level: LogLevel, msg: string, fields?: LogFields): void {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[this.minLevel]) return;
    // Stamp the active request correlation (requestId/tool) so a tool call and
    // the GitBook fetch lines it spawns share an id. Explicit fields win.
    const reqCtx = getRequestContext();
    const record = {
      level,
      time: new Date().toISOString(),
      name: "gitbook-mcp",
      msg,
      ...(reqCtx
        ? { requestId: reqCtx.requestId, ...(reqCtx.tool ? { tool: reqCtx.tool } : {}) }
        : {}),
      ...this.bindings,
      ...fields,
    };
    const safe = maskSecrets(record, this.literalSecret) as Record<string, unknown>;
    try {
      process.stderr.write(`${JSON.stringify(safe)}\n`);
    } catch {
      // Last-resort: never let logging throw and take down a request.
    }
  }

  debug(msg: string, fields?: LogFields): void {
    this.emit("debug", msg, fields);
  }
  info(msg: string, fields?: LogFields): void {
    this.emit("info", msg, fields);
  }
  warn(msg: string, fields?: LogFields): void {
    this.emit("warn", msg, fields);
  }
  error(msg: string, fields?: LogFields): void {
    this.emit("error", msg, fields);
  }
  child(bindings: LogFields): Logger {
    return new StderrLogger(this.minLevel, this.literalSecret, { ...this.bindings, ...bindings });
  }
}

export function createLogger(opts: {
  level: LogLevel;
  /** Literal secret to scrub from all log strings (the GitBook token). */
  redactSecret?: string;
}): Logger {
  return new StderrLogger(opts.level, opts.redactSecret);
}
