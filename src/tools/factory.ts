import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z, type ZodRawShape } from "zod";
import type { ManifestRow } from "./manifest.js";
import {
  type ToolContext,
  jsonResult,
  guard,
  READ_ANNOTATIONS,
  WRITE_ANNOTATIONS,
  DESTRUCTIVE_ANNOTATIONS,
} from "./shared.js";

/**
 * Manifest-driven registration for the generic (non-bespoke) tools. ONE factory
 * covers every operation in every toolset — there are no per-op hand-written
 * handlers, which is also what keeps v8 `functions` coverage healthy (one
 * covered function, not hundreds of closures).
 *
 * Argument mapping needs no TS-signature parsing: the manifest gives `pathParams`
 * (the leading positional args, in URL order) and `dataArg` (whether the method
 * takes a body/query slot after them). The tool's input is therefore one string
 * field per path param plus an optional freeform `body` object forwarded as the
 * body (writes) or query (reads). Per-op typed body schemas are a deliberate
 * non-goal here; high-value ops can be promoted to bespoke handlers later.
 */
export function registerGenericTool(server: McpServer, ctx: ToolContext, row: ManifestRow): void {
  server.registerTool(
    row.name,
    {
      title: row.summary,
      description: describe(row),
      inputSchema: buildInputSchema(row),
      annotations: annotationsFor(row.kind),
    },
    guard(
      ctx,
      row.name,
      async (input: Record<string, unknown>) => {
        const args: unknown[] = row.pathParams.map((p) => input[p]);
        if (row.dataArg && input.body !== undefined) args.push(input.body);
        const data =
          row.returnShape === "items"
            ? await ctx.gitbook.callList(row.namespace, row.op, args)
            : await ctx.gitbook.call(row.namespace, row.op, args);
        return jsonResult(data) satisfies CallToolResult;
      },
      row.kind === "read" ? undefined : { audit: true },
    ),
  );
}

function annotationsFor(kind: ManifestRow["kind"]): ToolAnnotations {
  if (kind === "read") return READ_ANNOTATIONS;
  if (kind === "destructive") return DESTRUCTIVE_ANNOTATIONS;
  return WRITE_ANNOTATIONS;
}

function buildInputSchema(row: ManifestRow): ZodRawShape {
  const shape: Record<string, z.ZodType> = {};
  for (const p of row.pathParams) {
    shape[p] = z.string().describe(`Path parameter: ${p}.`);
  }
  if (row.dataArg) {
    shape.body = z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        row.kind === "read"
          ? "Optional query parameters as a JSON object (e.g. { limit, page })."
          : "Request body as a JSON object, per the GitBook API for this operation.",
      );
  }
  return shape;
}

function describe(row: ManifestRow): string {
  let d = `${row.summary}. (${row.verb} ${row.path})`;
  if (row.kind === "destructive") d += " DESTRUCTIVE / irreversible — changes or removes data.";
  if (row.async) {
    d +=
      " Asynchronous — GitBook exposes no status endpoint, so treat the result as 'started, not confirmed' and verify in GitBook.";
  }
  return d;
}
