# gitbook-mcp

A **minimal, local MCP server** that wraps the official [`@gitbook/api`](https://www.npmjs.com/package/@gitbook/api)
client so an MCP host (Claude Code, Claude Desktop, …) can **read** your GitBook
content and drive a **change-request write workflow**.

- Transport: **stdio only** (local). No HTTP server, so the token never leaves the process.
- Auth: a GitBook personal access token from the `GITBOOK_TOKEN` env var.
- Built on `@modelcontextprotocol/sdk` 1.x (production line) + `@gitbook/api` 0.183.

---

## ⚠️ Honest limitation — GitBook has no "edit this page body" API

GitBook's public REST API (and therefore this client) **does not expose direct
page CRUD** (`createPage` / `updatePage` exist only as the GitBook Assistant's
*internal* tool names, not as REST methods). Content authoring goes through:

1. **Change requests** — open a draft branch (`createChangeRequest`), review, then `mergeChangeRequest` to publish.
2. **Content import** — `startImportRun` imports a **website URL** (or files) into a space/change-request/page, AI-enhanced by default. This is the supported "write content" primitive.
3. **Git Sync** — for fine-grained, paragraph-level authoring, connect the space to a Git repo and edit markdown there. *(Not wired into this MCP; it's the recommended path if you want Claude to write prose precisely.)*

So this server is **read-rich** (spaces, pages as markdown, search) with a
**coarse, review-gated write** path (change request + import + merge). It cannot
"rewrite paragraph 3 of page X" via the API — that's a Git Sync workflow.

---

## 🔐 Security

The GitBook token carries your **full account privileges** (no per-scope tokens).
Treat it like a password:

- This server only ever uses it over **local stdio** — never expose it via HTTP.
- Keep it in `.env` (gitignored) or your MCP host's `env` config. **Never commit it.**
- Building your own thin wrapper (this) is safer than handing the token to an
  unvetted third-party MCP — you control every line that touches the token.

---

## Setup

```bash
cd ~/Developer/gitbook-mcp
npm install
npm run build           # tsc → dist/server.js

cp .env.example .env    # then put your real token in .env (for local `npm start`)
```

Create a token: **GitBook → Settings → Developer → Personal access tokens.**

Quick local check (boots, lists tools):

```bash
GITBOOK_TOKEN=your_token npm start    # Ctrl-C to stop; it speaks MCP over stdio
```

## Register in Claude Code

CLI:

```bash
claude mcp add gitbook \
  --env GITBOOK_TOKEN=gb_api_xxx \
  -- node /Users/jhy/Developer/gitbook-mcp/dist/server.js
```

…or a `.mcp.json` (keep the token out of version control — use your shell env):

```json
{
  "mcpServers": {
    "gitbook": {
      "command": "node",
      "args": ["/Users/jhy/Developer/gitbook-mcp/dist/server.js"],
      "env": { "GITBOOK_TOKEN": "gb_api_xxx" }
    }
  }
}
```

Then `/mcp` in Claude Code should list **gitbook** with 11 tools.

## Tools

| Tool | R/W | Purpose |
|---|---|---|
| `gitbook_whoami` | read | Authenticated user (id, name, email) |
| `gitbook_list_orgs` | read | Organizations you can access → `orgId` |
| `gitbook_list_spaces` | read | Spaces in an org (`orgId`) |
| `gitbook_get_space` | read | One space by id |
| `gitbook_list_pages` | read | Page tree of a space's current revision |
| `gitbook_get_page` | read | A page as **markdown** (default) or structured **document** |
| `gitbook_search` | read | Full-text search (`orgId` org-wide, or `spaceId` one space) |
| `gitbook_create_change_request` | write | Open a draft change request → `changeRequestId` |
| `gitbook_import_content` | write | Import a website URL into a space/change-request/page (AI-enhanced) |
| `gitbook_comment_change_request` | write | Post a markdown comment on a change request |
| `gitbook_merge_change_request` | **write · destructive** | Publish a change request to the live docs |

Typical write flow: `create_change_request` → `import_content` (target that CR) →
review in GitBook → `merge_change_request`.

## Notes / gotchas (pinned to @gitbook/api 0.183.0)

- **`startImportRun` lives under the singular `client.org` namespace**, not `client.orgs` (plural). The plural `orgs` holds list/search; the singular `org` holds account-level ops (imports, subdomains…). Verified at runtime.
- **Broken inherited types:** `@gitbook/api` 0.183 ships a `.d.ts` whose export graph does not surface `GitBookAPI`'s inherited `Api` members (`user`/`spaces`/`orgs`/`org`), so TypeScript sees them as missing (reproduced on TS 5.7 and 6.0). The runtime objects are correct. `src/server.ts` casts the client through a small `GitBookSurface` facade typing only the methods used. If a future `@gitbook/api` fixes the export, drop the facade.
- Node ≥ 18 (global `fetch`). Built/tested on Node 25.

## Dev

```bash
npm run build      # tsc
npm run dev        # node --experimental-strip-types src/server.ts (no build step)
```
