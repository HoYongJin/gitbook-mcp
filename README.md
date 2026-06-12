# gitbook-mcp

A **production-grade [Model Context Protocol](https://modelcontextprotocol.io) server for GitBook.**
It lets an MCP host (Claude Code, Claude Desktop, Cursor, …) **read** your GitBook
content and drive a **change-request write workflow**, over **stdio** or
**streamable HTTP**.

Built on the official [`@gitbook/api`](https://www.npmjs.com/package/@gitbook/api)
client and [`@modelcontextprotocol/sdk`](https://github.com/modelcontextprotocol/typescript-sdk) 1.x.

- **11 tools** — 7 read + 4 change-request write (write tools are hidden in read-only mode).
- **Resources** — pages addressable as `gitbook://{spaceId}/{pageId}`.
- **Two transports** — stdio (local) and streamable HTTP (multi-session, bearer-gated).
- **Resilient** — request timeouts, bounded retries with backoff, rate-limit aware.
- **Safe** — read-only mode, env-only token, secret redaction, localhost-bound HTTP.

---

## ⚠️ What GitBook's API can and cannot write

GitBook's public API has **no direct "edit this page body" endpoint**
(`createPage`/`updatePage` exist only as the GitBook Assistant's _internal_ tool
names, not as REST methods). Content authoring goes through:

1. **Change requests** — open a draft (`gitbook_create_change_request`), review, then `gitbook_merge_change_request` to publish.
2. **Content import** — `gitbook_import_content` imports a **web page URL** into a space/change-request/page, AI-enhanced by default. This is the supported "write content" primitive. Imports are asynchronous, and GitBook exposes no status-poll endpoint.
3. **Git Sync** — for fine-grained, paragraph-level authoring, connect the space to a Git repo and edit markdown there. _(Out of scope for this server; it is the right path if you need precise prose edits.)_

So this server is **read-rich** with a **coarse, review-gated write** path. It
cannot rewrite a specific paragraph via the API.

---

## Install

```bash
# From source (local use):
cd gitbook-mcp && npm install && npm run build
# → run with:  node dist/index.js   (or `npm start`)

# Or, once published to an npm scope you own:
npx @your-scope/gitbook-mcp
```

> The package name is **scoped** (`@jhy/gitbook-mcp`) — change the scope to one
> you own before publishing. The unscoped `gitbook-mcp` on npm belongs to a
> different project, so publishing under it would fail.

Create a token at **GitBook → Settings → Developer → Personal access tokens**.

## Configure in your MCP client

### Claude Code

```bash
# Local build:
claude mcp add gitbook \
  --env GITBOOK_TOKEN=gb_api_xxx \
  -- node /absolute/path/to/gitbook-mcp/dist/index.js
```

### `.mcp.json` / Claude Desktop config

```json
{
  "mcpServers": {
    "gitbook": {
      "command": "node",
      "args": ["/absolute/path/to/gitbook-mcp/dist/index.js"],
      "env": { "GITBOOK_TOKEN": "gb_api_xxx" }
    }
  }
}
```

(After publishing to your own scope, replace `command`/`args` with
`"command": "npx", "args": ["@your-scope/gitbook-mcp"]`.)

Run read-only (recommended unless you need writes) by adding `"--read-only"` to
`args`, or `"GITBOOK_READONLY": "true"` to `env`.

## Configuration

All configuration is via environment variables (see [`.env.example`](./.env.example)).
The token is **never** taken from a CLI argument.

| Variable                  | Default                   | Description                                                    |
| ------------------------- | ------------------------- | -------------------------------------------------------------- |
| `GITBOOK_TOKEN`           | —                         | **Required.** Personal access token (account-wide privileges). |
| `GITBOOK_ENDPOINT`        | `https://api.gitbook.com` | API base URL.                                                  |
| `GITBOOK_READONLY`        | `false`                   | Hide all write tools when true.                                |
| `GITBOOK_TRANSPORT`       | `stdio`                   | `stdio` or `http`.                                             |
| `GITBOOK_HTTP_HOST`       | `127.0.0.1`               | HTTP bind host.                                                |
| `GITBOOK_HTTP_PORT`       | `3000`                    | HTTP port.                                                     |
| `GITBOOK_HTTP_AUTH_TOKEN` | —                         | Bearer token required on the HTTP transport.                   |
| `GITBOOK_LOG_LEVEL`       | `info`                    | `debug`/`info`/`warn`/`error` (logs → stderr).                 |
| `GITBOOK_TIMEOUT_MS`      | `30000`                   | Per-request timeout.                                           |
| `GITBOOK_MAX_RETRIES`     | `5`                       | Max retries on 429/5xx/transport errors.                       |
| `GITBOOK_MAX_PAGES`       | `20`                      | Pagination safety cap.                                         |

CLI flags: `--stdio` / `--http` (transport), `--read-only`, `--port <n>`.

## Tools

| Tool                             | R/W                     | Purpose                                                      |
| -------------------------------- | ----------------------- | ------------------------------------------------------------ |
| `gitbook_whoami`                 | read                    | Authenticated user.                                          |
| `gitbook_list_orgs`              | read                    | Organizations you can access.                                |
| `gitbook_list_spaces`            | read                    | Spaces in an org.                                            |
| `gitbook_get_space`              | read                    | One space by id.                                             |
| `gitbook_list_pages`             | read                    | Page tree of a space.                                        |
| `gitbook_get_page`               | read                    | A page as **markdown** (default) or structured **document**. |
| `gitbook_search`                 | read                    | Full-text search (org- or space-scoped).                     |
| `gitbook_create_change_request`  | write                   | Open a draft change request.                                 |
| `gitbook_import_content`         | write                   | Import a URL into a space/change-request (AI-enhanced).      |
| `gitbook_comment_change_request` | write                   | Post a markdown comment on a change request.                 |
| `gitbook_merge_change_request`   | **write · destructive** | Publish a change request.                                    |

Typical write flow: `create_change_request` → `import_content` (target that CR) →
review in GitBook → `merge_change_request`.

## Resources

Pages are exposed as resources at `gitbook://{spaceId}/{pageId}` (rendered as
markdown). Enumeration is intentionally not provided — discover page ids via
`gitbook_list_pages` / `gitbook_search`, then read by URI.

## Transports

- **stdio** (default): one server per process; the token stays in-process. Best
  for local IDE/CLI integrations.
- **streamable HTTP** (`--http`): one MCP session per `mcp-session-id`, suitable
  for hosted/remote use. Binds to `127.0.0.1`, enables DNS-rebinding protection,
  and requires a bearer token when `GITBOOK_HTTP_AUTH_TOKEN` is set. See
  [`SECURITY.md`](./SECURITY.md).

```bash
GITBOOK_TOKEN=… GITBOOK_HTTP_AUTH_TOKEN=… gitbook-mcp --http --port 3000
# → POST/GET/DELETE http://127.0.0.1:3000/mcp
```

## Development

```bash
npm install
npm run typecheck   # tsc on src + test
npm run lint        # eslint
npm run format      # prettier --write
npm test            # vitest (47 tests: config, errors, retry, client, tools, protocol conformance)
npm run build       # tsc → dist/ (+ chmod the bin)
```

## Architecture

```
src/
  index.ts            launcher: load config → pick transport → graceful shutdown
  config.ts           zod-validated env + CLI overrides (frozen Config)
  logger.ts           structured stderr logging + secret redaction
  server.ts           createServer(): McpServer factory (tools + resources)
  resources.ts        gitbook://{spaceId}/{pageId}
  gitbook/
    client.ts         typed, resilient wrapper over @gitbook/api
    resilient-fetch.ts timeouts + retry/backoff injected via the client's fetch
    errors.ts         HTTP/transport error classification → safe messages
  tools/
    read.ts write.ts  one registrar each; index.ts gates writes by read-only mode
    shared.ts         ToolContext + result/guard helpers
  transports/
    stdio.ts http.ts  the two transports
```

### Notes / gotchas (pinned to @gitbook/api 0.183.0)

- **tsconfig uses `moduleResolution: "Bundler"`**, not `NodeNext`. `@gitbook/api`
  0.183 ships a `.d.ts` that re-exports with extensionless relative specifiers
  (`export * from './client'`); under NodeNext those don't resolve and the entire
  client surface (and the `GitBookAPI` namespace members) silently disappears.
  Bundler resolution accepts them, giving full typing with no facade. Internal
  imports use explicit `.js` extensions so the emitted ESM runs on Node.
- **Import runs live under the singular `client.org` namespace**, not the plural
  `client.orgs` (which holds list/search). They are different runtime objects.
- **`gitbook_get_page` markdown vs document**: `format=markdown` returns rendered
  markdown; `format=document` returns GitBook's structured Document JSON.
- Node ≥ 20 (global `fetch`, `AbortSignal.any`).

## License

[MIT](./LICENSE)
