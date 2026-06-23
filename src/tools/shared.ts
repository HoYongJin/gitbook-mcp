import { randomUUID } from "node:crypto";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { Config } from "../config.js";
import { type Logger, redactSecret } from "../logger.js";
import type { GitBookClient } from "../gitbook/client.js";
import { describeError } from "../gitbook/errors.js";
import { runWithRequestContext } from "../request-context.js";
import { metrics } from "../metrics.js";

/** Everything a tool handler needs, injected (so tests can mock the client). */
export interface ToolContext {
  readonly gitbook: GitBookClient;
  readonly logger: Logger;
  readonly config: Config;
}

/**
 * A deliberate, model-facing input-validation error raised by a tool handler
 * (e.g. mutually-exclusive arguments). classifyError() preserves its `.message`
 * as a `validation` error — a plain `Error` would instead be flattened to the
 * generic "unknown" message, swallowing the guidance the model needs to self-correct.
 */
export class ToolInputError extends Error {
  override readonly name = "ToolInputError";
}

/**
 * Build a successful tool result. Always returns a text mirror (JSON) — every
 * MCP client can read it — plus `structuredContent` for clients that consume it.
 * structuredContent must be an object, so non-objects are wrapped.
 */
export function jsonResult(data: unknown): CallToolResult {
  const structuredContent: Record<string, unknown> =
    data !== null && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : { result: data };
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent,
  };
}

/**
 * Build an error tool result (isError:true) with a safe, classified message.
 * Pass the token so any accidental interpolation of it (e.g. a credential-bearing
 * URL) is scrubbed before reaching the model — the same invariant the logger holds.
 */
export function errorResult(err: unknown, secret?: string): CallToolResult {
  return {
    content: [{ type: "text", text: redactSecret(describeError(err), secret) }],
    isError: true,
  };
}

export interface GuardOptions {
  /** Emit info-level invoke/ok audit lines (for write/destructive tools). */
  audit?: boolean;
}

/**
 * Wrap a tool handler with uniform error handling, metrics, and logging, inside
 * a fresh request-correlation scope (a `requestId` is stamped on every log line
 * the call produces — tool, client, and fetch/retry — so one invocation is
 * traceable end to end). A thrown error becomes a clean `isError` result the
 * model can read (never leaks the token). Write/destructive tools (`audit:true`)
 * also emit info-level invoke/ok lines so there is an audit trail at the default
 * log level.
 */
export function guard<Args>(
  ctx: ToolContext,
  toolName: string,
  fn: (args: Args) => Promise<CallToolResult>,
  opts: GuardOptions = {},
): (args: Args) => Promise<CallToolResult> {
  return (args: Args) =>
    runWithRequestContext({ requestId: randomUUID(), tool: toolName }, async () => {
      const started = Date.now();
      metrics.inc("gitbook_tool_calls_total", { tool: toolName });
      if (opts.audit) ctx.logger.info("tool invoked", { tool: toolName });
      try {
        const result = await fn(args);
        const ms = Date.now() - started;
        if (result.isError) {
          // A handler that RETURNS isError (vs throws) is reporting bad user
          // input — labeled "validation" so it doesn't pollute the operational
          // error-rate signal that alerts page on.
          metrics.inc("gitbook_tool_errors_total", { tool: toolName, kind: "validation" });
          ctx.logger[opts.audit ? "warn" : "debug"]("tool returned error", { tool: toolName, ms });
        } else if (opts.audit) {
          ctx.logger.info("tool ok", { tool: toolName, ms });
        } else {
          ctx.logger.debug("tool ok", { tool: toolName, ms });
        }
        return result;
      } catch (err) {
        metrics.inc("gitbook_tool_errors_total", { tool: toolName, kind: "operational" });
        ctx.logger.error("tool failed", {
          tool: toolName,
          ms: Date.now() - started,
          error: describeError(err),
        });
        return errorResult(err, ctx.config.token);
      }
    });
}

export const READ_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: true,
};

export const WRITE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

export const DESTRUCTIVE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
};
