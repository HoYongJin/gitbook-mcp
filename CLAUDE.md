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

- **Full API coverage (~345 tools)**: every `@gitbook/api` operation, organized into
  **config-gated toolsets** (`GITBOOK_TOOLSETS`, default `core,change-requests`). The 11
  original tools keep their names and are in the default toolsets. Tool registration is
  driven by a **generated manifest** (`src/tools/manifest.ts`); counts are derived, never
  hardcoded. Write/destructive tools are _not registered_ when gated out (read-only mode /
  toolset off / destructive opt-in), so they never appear in `tools/list`.
- **Resource**: pages at `gitbook://{spaceId}/{pageId}` (markdown).
- **Two transports**: `stdio` (default, local) and Streamable HTTP (per-session,
  bearer + DNS-rebinding protection, loopback-bound by default).

## Commands

```bash
npm install
npm run typecheck     # tsc --noEmit on src (tsconfig.json) AND test (tsconfig.test.json)
npm run lint          # eslint (flat config)
npm run format        # prettier --write    (format:check = --check, CI uses this)
npm test              # vitest run  (unit + protocol + manifest-contract)
npm run test:watch    # vitest watch
npm run test:coverage # v8 coverage, 80% gate (excludes only src/index.ts launcher)
npm run generate:manifest  # regenerate src/tools/manifest.ts from @gitbook/api (CI checks drift)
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
                        (manifest-driven,     (gitbook://…)        (wraps @gitbook/api)
                         toolset+rw+destr. gated)                        │
                                                              createResilientFetch
                                                              (timeout + retry/backoff,
                                                               injected via serviceBinding)
```

| Path                             | Responsibility                                                                                                                                                            |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/index.ts`                   | Launcher: load config → create logger → pick transport → signal handling + bounded (5 s) graceful shutdown → last-resort `unhandledRejection`/`uncaughtException`.        |
| `src/config.ts`                  | The **only** place that reads `process.env`/`argv`. Zod-validated, returns a **frozen** `Config`. Env + a few CLI overrides.                                              |
| `src/logger.ts`                  | Structured JSON logger → **stderr only**. Redacts the literal token, masks secret-looking keys, stamps the active `requestId`/`tool`.                                     |
| `src/request-context.ts`         | AsyncLocalStorage request scope (`requestId`/`tool`) for log correlation; set in `guard()`.                                                                               |
| `src/metrics.ts`                 | Process-global Prometheus registry (`metrics` singleton); rendered at `/metrics`. `metrics.reset()` in tests.                                                             |
| `src/limiter.ts`                 | Async concurrency semaphore; bounds outbound GitBook requests via `resilient-fetch`.                                                                                      |
| `src/server.ts`                  | `createServer()` — builds an `McpServer`, registers tools + resources. Inject a mock `GitBookClient` here in tests.                                                       |
| `src/resources.ts`               | `gitbook://{spaceId}/{pageId}` resource template (`list: undefined` — no enumeration).                                                                                    |
| `src/gitbook/client.ts`          | Thin typed wrapper over `@gitbook/api`; the only domain surface the tools use. Normalizes cursor pagination into `{ items, nextCursor }`.                                 |
| `src/gitbook/resilient-fetch.ts` | `fetch`-shaped wrapper: per-attempt timeout + bounded retry with full-jitter backoff + concurrency cap; `Retry-After` / `X-RateLimit-Reset` aware.                        |
| `src/gitbook/import-url.ts`      | URL guard (`isSafeFetchUrl`) for server-side-fetch ops: `import_content`, git import/export, context-connection URLs (http(s) only, no credentials).                      |
| `src/gitbook/errors.ts`          | Classifies any thrown error into a stable, non-leaky `ClassifiedError`.                                                                                                   |
| `src/tools/manifest.ts`          | **GENERATED** (`npm run generate:manifest`). One row per API op (namespace, verb, tags, toolset, kind, returnShape, path/body params). Source of truth — never hand-edit. |
| `src/tools/toolsets.ts`          | `TOOLSET_KEYS` + `DEFAULT_TOOLSETS`. `src/tools/index.ts` `registerTools` loops the manifest under three gates (toolset / read-only / destructive).                       |
| `src/tools/factory.ts`           | Generic manifest-driven handler factory (every non-bespoke op). `src/tools/bespoke.ts` holds the 11 grandfathered tools (hand-written handlers).                          |
| `src/tools/shared.ts`            | `ToolContext`, `jsonResult`/`errorResult`, the `guard()` wrapper, annotation presets.                                                                                     |
| `src/transports/{stdio,http}.ts` | The two transports. HTTP: per-session server+transport (capped + idle-reaped), per-IP rate limit, `/healthz` `/livez` `/readyz`, bearer-gated `/metrics`.                 |
| `src/version.ts`                 | `SERVER_NAME` (stable) + `SERVER_VERSION` (read from `package.json` at runtime).                                                                                          |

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
6. **Gating is at _registration_ time, not call time** (`tools/index.ts`
   `shouldRegister`). Three composed gates: (a) the row's toolset is enabled; (b)
   read tools always, write/destructive only when `!readOnly`; (c) NEW destructive
   ops need `allowDestructive`, but `legacy` ops (the original `merge`) are exempt.
   A gated-out tool must never appear in `tools/list`.
7. **`src/tools/manifest.ts` is generated — never hand-edit it.** Change the
   override tables in `scripts/generate-manifest.mjs` and re-run
   `npm run generate:manifest`. CI fails on drift; a contract test asserts every
   `(namespace, method)` is a real `@gitbook/api` function.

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

## Adding / changing tools (the manifest-driven pattern)

Most tools come from the manifest automatically — you rarely hand-write one.

- **New API surface (bumped `@gitbook/api`):** run `npm run generate:manifest`. New ops
  appear as generic tools in their tag-group's toolset. Adjust the override tables in
  `scripts/generate-manifest.mjs` (`TAG_TO_TOOLSET`, `TOOLSET_OVERRIDE`, `KIND_OVERRIDE`,
  `EXCLUDE`, `BESPOKE`, `LEGACY`) if the defaults are wrong, then regenerate. Counts derive
  from the manifest — do NOT hardcode them in tests (the bijection test in
  `test/conformance.test.ts` / `test/tools.test.ts` enforces this).
- **Promoting a generic tool to bespoke** (custom schema/validation/result handling, e.g.
  the search XOR guard or merge's conflict→isError): add it to `BESPOKE` in the generator
  (maps op → grandfathered tool name), regenerate, and add the hand-written entry to
  `src/tools/bespoke.ts` (`server.registerTool(...)` wrapped in `guard(ctx, name, …)`, using
  `READ_/WRITE_/DESTRUCTIVE_ANNOTATIONS` and `{audit:true}` for writes). Add the domain
  method to `GitBookClient`.
- **A URL-bearing input** must keep the `isSafeFetchUrl` refinement/assert (never route it
  through the bare generic invoker).
- Update the README toolset table + CHANGELOG when the surface changes.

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
