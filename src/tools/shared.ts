import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { Config } from "../config.js";
import { type Logger, redactSecret } from "../logger.js";
import type { GitBookClient } from "../gitbook/client.js";
import { describeError } from "../gitbook/errors.js";

/** Everything a tool handler needs, injected (so tests can mock the client). */
export interface ToolContext {
  readonly gitbook: GitBookClient;
  readonly logger: Logger;
  readonly config: Config;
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

/**
 * Wrap a tool handler with uniform error handling + logging. A thrown error
 * becomes a clean `isError` result the model can read (never leaks the token).
 */
export function guard<Args>(
  ctx: ToolContext,
  toolName: string,
  fn: (args: Args) => Promise<CallToolResult>,
): (args: Args) => Promise<CallToolResult> {
  return async (args: Args) => {
    const started = Date.now();
    try {
      const result = await fn(args);
      ctx.logger.debug("tool ok", { tool: toolName, ms: Date.now() - started });
      return result;
    } catch (err) {
      ctx.logger.error("tool failed", {
        tool: toolName,
        ms: Date.now() - started,
        error: describeError(err),
      });
      return errorResult(err, ctx.config.token);
    }
  };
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
