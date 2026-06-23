import { describe, it, expect, vi } from "vitest";

// Mock the SDK stdio transport so the test doesn't bind real process stdin/stdout.
vi.mock("@modelcontextprotocol/sdk/server/stdio.js", () => ({
  StdioServerTransport: class {
    onmessage?: unknown;
    onclose?: unknown;
    onerror?: unknown;
    async start(): Promise<void> {}
    async send(): Promise<void> {}
    async close(): Promise<void> {}
  },
}));

import { runStdio } from "../src/transports/stdio.js";
import { makeConfig, makeLogger } from "./helpers.js";

describe("runStdio", () => {
  it("connects a server over stdio and closes cleanly", async () => {
    const running = await runStdio(makeConfig(), makeLogger());
    expect(typeof running.close).toBe("function");
    await expect(running.close()).resolves.toBeUndefined();
  });

  it("registers write tools off in read-only mode without throwing", async () => {
    const logger = makeLogger();
    const info = vi.spyOn(logger, "info");
    const running = await runStdio(makeConfig({ GITBOOK_READONLY: "true" }), logger);
    // listening log carries the registered-tool count (7 in read-only).
    expect(info).toHaveBeenCalledWith(
      "listening on stdio",
      expect.objectContaining({ tools: 7, readOnly: true }),
    );
    await running.close();
  });
});
