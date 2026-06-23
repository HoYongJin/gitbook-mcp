# CLAUDE.md

Guidance for Claude Code (and other AI agents) working in this repository. Keep
this file accurate when you change the code — it is loaded into context every
session, so treat it as the single source of truth for conventions and gotchas.

## What this is

An **MCP (Model Context Protocol) server for GitBook**. It lets an MCP host
(Claude Code/Desktop, Cursor, …) **read** GitBook content and drive a
**change-request write workflow**, over **stdio** or **Streamable HTTP**.

Built on the official [`@gitbook/api`](https://www.npmjs.com/package/@gitbook/api)
(`0.183.x`) and [`@modelcontextprotocol/sdk`](https://github.com/modelcontextprotocol/typescript-sdk)
(`1.29.x`). TypeScript, ESM, Node ≥ 20.

- **11 tools**: 7 read + 4 change-request write (write tools are _not registered_
  in read-only mode, so they never appear in `tools/list`).
- **Resource**: pages at `gitbook://{spaceId}/{pageId}` (markdown).
- **Two transports**: `stdio` (default, local) and Streamable HTTP (per-session,
  bearer + DNS-rebinding protection, loopback-bound by default).

## Commands

```bash
npm install
npm run typecheck     # tsc --noEmit on src (tsconfig.json) AND test (tsconfig.test.json)
npm run lint          # eslint (flat config)
npm run format        # prettier --write    (format:check = --check, CI uses this)
npm test              # vitest run  (103 tests, 12 files)
npm run test:watch    # vitest watch
npm run test:coverage # v8 coverage, 80% gate (excludes only src/index.ts launcher)
npm run build         # clean dist/ → tsc → chmod +x dist/index.js
npm run dev           # build then run
npm start             # node dist/index.js
```

**Before claiming a change is done, run the full CI gate locally** (CI fails on any
of these, and on a non-clean `git diff` afterward):

```bash
npm run typecheck && npm run lint && npm run format:check && npm run build && npm test && git diff --exit-code
```

## Architecture & data flow

```
index.ts ─ loadConfig() ─→ createLogger() ─→ runStdio | runHttp
                                                  │
                                          createServer(config, logger, gitbook?)
                                                  │  (McpServer factory)
                              ┌───────────────────┼───────────────────┐
                        registerTools        registerResources    GitBookClient
                        (read + write,        (gitbook://…)        (wraps @gitbook/api)
                         gated by readOnly)                              │
                                                              createResilientFetch
                                                              (timeout + retry/backoff,
                                                               injected via serviceBinding)
```

| Path                             | Responsibility                                                                                                                                                     |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/index.ts`                   | Launcher: load config → create logger → pick transport → signal handling + bounded (5 s) graceful shutdown → last-resort `unhandledRejection`/`uncaughtException`. |
| `src/config.ts`                  | The **only** place that reads `process.env`/`argv`. Zod-validated, returns a **frozen** `Config`. Env + a few CLI overrides.                                       |
| `src/logger.ts`                  | Structured JSON logger → **stderr only**. Redacts the literal token, masks secret-looking keys, stamps the active `requestId`/`tool`.                              |
| `src/request-context.ts`         | AsyncLocalStorage request scope (`requestId`/`tool`) for log correlation; set in `guard()`.                                                                        |
| `src/metrics.ts`                 | Process-global Prometheus registry (`metrics` singleton); rendered at `/metrics`. `metrics.reset()` in tests.                                                      |
| `src/limiter.ts`                 | Async concurrency semaphore; bounds outbound GitBook requests via `resilient-fetch`.                                                                               |
| `src/server.ts`                  | `createServer()` — builds an `McpServer`, registers tools + resources. Inject a mock `GitBookClient` here in tests.                                                |
| `src/resources.ts`               | `gitbook://{spaceId}/{pageId}` resource template (`list: undefined` — no enumeration).                                                                             |
| `src/gitbook/client.ts`          | Thin typed wrapper over `@gitbook/api`; the only domain surface the tools use. Normalizes cursor pagination into `{ items, nextCursor }`.                          |
| `src/gitbook/resilient-fetch.ts` | `fetch`-shaped wrapper: per-attempt timeout + bounded retry with full-jitter backoff + concurrency cap; `Retry-After` / `X-RateLimit-Reset` aware.                 |
| `src/gitbook/import-url.ts`      | SSRF guard for `import_content` `sourceUrl` (http(s) only, no credentials).                                                                                        |
| `src/gitbook/errors.ts`          | Classifies any thrown error into a stable, non-leaky `ClassifiedError`.                                                                                            |
| `src/tools/{read,write}.ts`      | One registrar each. `index.ts` calls read always, write only when `!readOnly`.                                                                                     |
| `src/tools/shared.ts`            | `ToolContext`, `jsonResult`/`errorResult`, the `guard()` wrapper, annotation presets.                                                                              |
| `src/transports/{stdio,http}.ts` | The two transports. HTTP: per-session server+transport (capped + idle-reaped), per-IP rate limit, `/healthz` `/livez` `/readyz`, bearer-gated `/metrics`.          |
| `src/version.ts`                 | `SERVER_NAME` (stable) + `SERVER_VERSION` (read from `package.json` at runtime).                                                                                   |

## Non-negotiable invariants (break these and the server breaks subtly)

1. **Never write to `stdout`.** In stdio transport, stdout carries JSON-RPC
   frames; any stray write corrupts the protocol. Use the `logger` (→ stderr).
   ESLint enforces `no-console` (only `console.error` is allowed); don't add
   `console.log`.
2. **The token comes from `process.env.GITBOOK_TOKEN` only — never `argv`.**
   Process args leak via `ps`/`/proc`/shell history. Don't add a `--token` flag.
3. **Secret redaction is an invariant.** Anything that can reach a log line, an
   error message, or a tool result passes through `redactSecret(...)` /
   `maskSecrets(...)`. Preserve this when adding error paths.
4. **`config.ts` is the sole reader of `process.env`/`argv`.** Everything else
   takes the frozen `Config` by injection. Don't sprinkle `process.env` reads.
5. **Internal imports use explicit `.js` extensions** (`./config.js`), because we
   emit real Node ESM. Type-only imports must use `import type` (tsconfig has
   `verbatimModuleSyntax: true`).
6. **Write-tool gating is at _registration_ time, not call time.** Read-only mode
   must keep write tools out of `tools/list` entirely (see `tools/index.ts`).

## Gotchas pinned to dependencies

- **`tsconfig` uses `moduleResolution: "Bundler"`, NOT `NodeNext`.** `@gitbook/api`
  0.183 ships a `.d.ts` that re-exports with _extensionless_ relative specifiers
  (`export * from './client'`). Under `NodeNext` those don't resolve and the
  entire client surface + `GitBookAPI` namespace members silently vanish (you'd be
  tempted to write a facade — don't; just keep Bundler). `module: "ESNext"` still
  emits valid Node ESM. **Do not "fix" this to NodeNext.**
- **Import runs live on the SINGULAR `client.org` namespace**
  (`api.org.startImportRun`), while list/search live on the PLURAL `client.orgs`.
  They are different runtime objects — easy to conflate.
- **`gitbook_get_page` `format`**: `markdown` (default) returns rendered markdown
  on a `.markdown` field; `document` returns GitBook's structured Document JSON.
- **GitBook has no "edit page body" REST endpoint.** Content is written via
  `createChangeRequest` → `importContent` (imports a _web page URL_, async, no
  status-poll endpoint) → `mergeChangeRequest`. Don't look for `updatePage`.
- Requires Node ≥ 20 for global `fetch` and `AbortSignal.any`.

## Adding a tool (the established pattern)

1. Add the registration in `src/tools/read.ts` or `write.ts` using
   `server.registerTool(name, { title, description, inputSchema, annotations }, guard(ctx, name, handler))`.
2. Wrap the handler in `guard(ctx, name, …)` so errors become clean `isError`
   results (and are logged + redacted). Return via `jsonResult(...)`.
3. Use the right annotation preset from `shared.ts`: `READ_ANNOTATIONS`,
   `WRITE_ANNOTATIONS`, or `DESTRUCTIVE_ANNOTATIONS` (merge is destructive).
4. **Append the tool name to the array returned by the registrar** — it's the
   source of truth asserted by the conformance tests.
5. Add a domain method to `GitBookClient` rather than calling `@gitbook/api`
   directly from a tool.
6. Update the conformance test counts (`test/conformance.test.ts`,
   `test/tools.test.ts` assert 11 / 7) and the README/CHANGELOG tool tables.

## Testing conventions

- `test/helpers.ts`: `makeConfig(env, argv)` (token pre-filled), `makeLogger()`
  (silent), `makeMockClient(overrides)` (cast a partial `GitBookClient`).
- Inject the mock client via the 3rd arg of `createServer(config, logger, gitbook)`.
- `test/client.test.ts` mocks the `@gitbook/api` shape via the `GitBookClient`'s
  3rd constructor arg (`api?: GitBookAPI`).
- Protocol-level tests use `InMemoryTransport` + the real MCP `Client`.

## Production hardening (what exists now)

- **No auto-pagination by design.** list/search tools return a single page +
  `nextCursor`; the caller paginates. (`GITBOOK_MAX_PAGES` was removed — it was
  dead config.) Don't reintroduce auto-pagination without a bounded cap.
- **HTTP session store is bounded:** `GITBOOK_HTTP_MAX_SESSIONS` cap (503 when
  full) + an idle reaper (`GITBOOK_HTTP_SESSION_TTL_MS`). Per-IP rate limiting on
  `/mcp`. Don't store unbounded per-session state.
- **Observability:** `metrics.ts` (process-global registry, served at `/metrics`),
  request-correlation ids via `request-context.ts` (AsyncLocalStorage; the logger
  stamps `requestId`/`tool`), and info-level audit logs for write tools (the
  `audit: true` GuardOptions). Increment metrics through the `metrics` singleton.
- **SSRF guard:** `gitbook/import-url.ts` validates `import_content` `sourceUrl`
  (http(s) only, no embedded credentials) — used both as a zod refinement and in
  the client. Keep both.
- **Outbound concurrency** is capped in `resilient-fetch.ts` via the `limiter.ts`
  semaphore (`GITBOOK_MAX_CONCURRENCY`).
- Remaining gaps and the full analysis live in `docs/production-readiness.md`
  (git-ignored): no real-API contract test, no distributed tracing, manual release.

## House style

- Match the existing voice in comments: terse, explains _why_ (the non-obvious
  constraint), not _what_. Don't add narration comments.
- Prettier: 100 col, double quotes, semicolons, trailing commas. Run `npm run
format` before finishing.
- `strict` + `noUncheckedIndexedAccess` + `noImplicitOverride` are on. Index
  access is `T | undefined`; handle it (or justify a `!`).
