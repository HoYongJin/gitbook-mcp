import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Per-request correlation, threaded implicitly via AsyncLocalStorage so we do
 * not have to plumb a request id through every function signature. The logger
 * reads the active context and stamps `requestId` (and `tool`) onto every line,
 * so a tool call and the GitBook fetch/retry lines it triggers share an id —
 * the difference between debuggable and un-debuggable logs in production.
 *
 * The per-session HTTP logger separately binds `sessionId` via `logger.child`,
 * so HTTP logs carry both session and request correlation.
 */
export interface RequestContext {
  readonly requestId: string;
  readonly tool?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** Run `fn` with the given request context active for all async work it spawns. */
export function runWithRequestContext<T>(ctx: RequestContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

/** The active request context, or undefined outside any request scope. */
export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}
