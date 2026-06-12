import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import express from "express";
import type { Request, Response, NextFunction } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { ConfigError, type Config } from "../config.js";
import type { Logger } from "../logger.js";
import { createServer } from "../server.js";
import type { RunningTransport } from "./stdio.js";

const SESSION_HEADER = "mcp-session-id";

function jsonRpcError(res: Response, status: number, code: number, message: string): void {
  res.status(status).json({ jsonrpc: "2.0", error: { code, message }, id: null });
}

/** Constant-time string comparison that does not leak length. Exported for tests. */
export function secretEquals(a: string, b: string): boolean {
  const ah = createHash("sha256").update(a).digest();
  const bh = createHash("sha256").update(b).digest();
  return timingSafeEqual(ah, bh);
}

/**
 * Run the server over Streamable HTTP with one transport+server per session.
 *
 * Security: binds to 127.0.0.1 by default, enables DNS-rebinding protection
 * (Host/Origin allow-lists), and — when GITBOOK_HTTP_AUTH_TOKEN is set —
 * requires a matching bearer token on every request. Running without an auth
 * token is allowed only for localhost development and is logged as a warning.
 */
export async function runHttp(config: Config, logger: Logger): Promise<RunningTransport> {
  const { host, port, authToken } = config.http;
  const loopbackHosts = new Set(["127.0.0.1", "::1", "localhost", "[::1]"]);
  const isLoopback = loopbackHosts.has(host);
  const allowedHosts = [
    `${host}:${port}`,
    `localhost:${port}`,
    `127.0.0.1:${port}`,
    `[::1]:${port}`,
  ];
  const allowedOrigins = [
    `http://${host}:${port}`,
    `http://localhost:${port}`,
    `http://127.0.0.1:${port}`,
    `http://[::1]:${port}`,
  ];

  if (!authToken) {
    // Fail closed: an unauthenticated server reachable beyond loopback is a
    // remote-write exposure (esp. with the change-request write tools).
    if (!isLoopback) {
      throw new ConfigError(
        `Refusing to bind the HTTP transport to non-loopback host "${host}" without GITBOOK_HTTP_AUTH_TOKEN. ` +
          `Set GITBOOK_HTTP_AUTH_TOKEN, or bind to 127.0.0.1.`,
      );
    }
    logger.warn(
      "HTTP transport has NO auth token (GITBOOK_HTTP_AUTH_TOKEN unset) — only safe on a trusted local interface",
      { host, port },
    );
  }

  const app = express();
  app.disable("x-powered-by");

  // Bearer auth runs BEFORE body parsing so unauthenticated requests are
  // rejected before any body is buffered.
  app.use("/mcp", (req: Request, res: Response, next: NextFunction) => {
    if (!authToken) return next();
    const header = req.headers.authorization ?? "";
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match || !secretEquals(match[1]!, authToken)) {
      jsonRpcError(res, 401, -32001, "Unauthorized");
      return;
    }
    next();
  });
  app.use("/mcp", express.json({ limit: "4mb" }));

  const transports = new Map<string, StreamableHTTPServerTransport>();

  app.post("/mcp", async (req: Request, res: Response) => {
    try {
      const sessionId = req.headers[SESSION_HEADER] as string | undefined;
      let transport = sessionId ? transports.get(sessionId) : undefined;

      if (!transport) {
        if (sessionId || !isInitializeRequest(req.body)) {
          jsonRpcError(res, 400, -32000, "No valid session; send an initialize request first");
          return;
        }
        // New session: build a dedicated transport + server.
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          enableDnsRebindingProtection: true,
          allowedHosts,
          allowedOrigins,
          onsessioninitialized: (id: string) => {
            transports.set(id, transport!);
            logger.info("http session opened", { sessionId: id, sessions: transports.size });
          },
        });
        transport.onclose = () => {
          const id = transport!.sessionId;
          if (id && transports.delete(id)) {
            logger.info("http session closed", { sessionId: id, sessions: transports.size });
          }
        };
        const { server } = createServer(config, logger);
        await server.connect(transport);
      }

      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      logger.error("http POST /mcp failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      if (!res.headersSent) jsonRpcError(res, 500, -32603, "Internal server error");
    }
  });

  // GET = open the SSE stream for an existing session; DELETE = terminate it.
  const bySession = async (req: Request, res: Response): Promise<void> => {
    const sessionId = req.headers[SESSION_HEADER] as string | undefined;
    const transport = sessionId ? transports.get(sessionId) : undefined;
    if (!transport) {
      jsonRpcError(res, 400, -32000, "Unknown or missing session id");
      return;
    }
    await transport.handleRequest(req, res);
  };
  app.get("/mcp", bySession);
  app.delete("/mcp", bySession);

  const httpServer = app.listen(port, host, () => {
    logger.info("listening on http", {
      host,
      port,
      readOnly: config.readOnly,
      gated: Boolean(authToken), // bearer auth required? (field name avoids log redaction)
    });
  });

  return {
    close: async () => {
      // Close per-session transports FIRST — this ends their SSE streams so the
      // keep-alive connections drain; otherwise httpServer.close() never fires.
      for (const transport of transports.values()) {
        await transport.close().catch(() => {});
      }
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
