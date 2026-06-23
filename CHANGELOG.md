# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.0.0] - 2026-06-23

Full GitBook API coverage: the server now exposes **all 345 practical operations**
(346 of 355 namespaced ops; 8 streaming/trivial carve-outs and 1 root system-info op
are intentionally not exposed), organized into **config-gated toolsets**.

> **Compatibility:** the original **11 tools keep their exact names and behavior** and
> are **enabled by default** (in the `core` + `change-requests` toolsets), including
> `gitbook_merge_change_request`. Upgrading changes the _default_ `tools/list` surface
> (now ~89 tools: the 11 + the change-request review/merge loop + content reads) and the
> test/conformance contract, hence the major bump.

### Added

- **Toolsets:** `GITBOOK_TOOLSETS` (CSV of toolset keys, or `all`; unset → `core,change-requests`;
  unknown key fails closed). Toolsets: `core`, `change-requests`, `collections`, `sites`,
  `site-ai`, `site-insights`, `integrations`, `data`, `git`, `public`, `org-admin`. Plus
  `--toolsets` CLI flag.
- **Destructive opt-in:** `GITBOOK_ALLOW_DESTRUCTIVE` (+ `--allow-destructive`). NEW delete/
  unpublish/admin operations register only with this opt-in **and** `!readOnly`; the legacy
  `merge` tool is exempt (back-compat).
- **Generated tool manifest** (`scripts/generate-manifest.mjs` → `src/tools/manifest.ts`):
  the single source of truth for the tool surface (counts, namespace, verb, tags, toolset,
  kind, return shape, path/body params). Re-run with `npm run generate:manifest`; a CI step
  fails on drift, and a contract test asserts every operation exists on `@gitbook/api`.
- **Generic invoker + factory:** `GitBookClient.call`/`callList` and a manifest-driven handler
  factory register every non-bespoke operation uniformly.
- Generalized URL safety (`isSafeFetchUrl`) now covers git import/export and context-connection
  URLs (http(s)-only, no embedded credentials), not just `import_content`.

### Changed

- The DNS-rebinding, redaction, resilient-fetch, metrics, audit-log, and read-only guarantees
  are unchanged and apply to every new tool. `@gitbook/api` is pinned to an exact version
  (churn guard for the `0.0.1-beta` API).

## [1.0.1] - 2026-06-23

Re-released through CI with **OIDC trusted publishing** (no long-lived token) and a
signed **provenance** attestation — 1.0.0 was bootstrapped with a local publish and
is unsigned. **No functional changes**; the code is identical to 1.0.0.

## [1.0.0] - 2026-06-23

First public release: an MCP server for GitBook exposing **7 read tools** and a
**4-tool change-request write workflow** plus a page resource, over **stdio** or
**Streamable HTTP**. Built on `@gitbook/api` 0.183 and `@modelcontextprotocol/sdk`
1.29; 103 unit/protocol tests, and verified end-to-end against the built artifact.

### Added

- **Read tools:** `gitbook_whoami`, `gitbook_list_orgs`, `gitbook_list_spaces`,
  `gitbook_get_space`, `gitbook_list_pages`, `gitbook_get_page` (markdown or
  structured document), `gitbook_search` (org- or space-scoped — exactly one).
- **Change-request write tools:** `gitbook_create_change_request`,
  `gitbook_import_content` (web-URL import; http(s)-only, embedded-credential
  guard), `gitbook_comment_change_request`, and `gitbook_merge_change_request`
  (destructive — a `result:"conflicts"` outcome is surfaced as an error because it
  does not publish). Write tools are **not registered** in read-only mode, so they
  never appear in `tools/list`.
- **Resource:** GitBook pages at `gitbook://{spaceId}/{pageId}` (markdown), with the
  same error-classification + token-redaction guarantees as the tools.
- **Transports:** stdio (default, local) and Streamable HTTP — per-session
  server/transport; constant-time bearer auth; DNS-rebinding protection with a
  configurable public-host allow-list (`GITBOOK_HTTP_ALLOWED_HOSTS` /
  `GITBOOK_HTTP_ALLOWED_ORIGINS`); loopback-bound by default and fail-closed on a
  non-loopback bind without an auth token; a bounded session store (cap + idle and
  absolute-lifetime reapers); per-IP rate limiting; `/healthz` `/livez` `/readyz`
  probes; and a bearer-gated Prometheus `/metrics`.
- **Resilience:** per-request timeouts, bounded retries with full-jitter backoff,
  `Retry-After` / `X-RateLimit-Reset` honored on 429 **and** 5xx, an outbound
  concurrency limiter, and **idempotency-aware retries** (5xx/timeout retries are
  suppressed for non-idempotent writes to avoid duplicate change requests, comments,
  or import runs).
- **Security:** token read from the environment only (never `argv`); secret
  redaction across logs, error messages, and tool/resource results; read-only mode;
  and a token-length floor that keeps every accepted token redactable.
- **Observability:** in-process Prometheus metrics (tool calls/errors, fetch
  retries, rate-limit hits, active sessions, resource reads); request-correlation
  ids stamped on every log line via AsyncLocalStorage; info-level audit logs for
  write/destructive tools. Logs are JSON to **stderr only** (stdout is the protocol).
- **Packaging / CI:** npm provenance (`--provenance` + `id-token`) with a resolvable
  `repository`; a `files` allowlist with no shipped source maps; a release-tag ==
  `package.json` version guard before publish; Node 20/22 CI
  (typecheck → lint → format → build → coverage gate → `npm audit`); Dependabot;
  CodeQL; and a Dockerfile for the HTTP transport.

> Published as `@hoyongjin/gitbook-mcp` from `github.com/HoYongJin/gitbook-mcp`.
> The CI publish job runs on a GitHub Release and requires the `@hoyongjin` scope to
> be owned by the publishing npm account and an `NPM_TOKEN` secret in the repo.

[2.0.0]: https://github.com/HoYongJin/gitbook-mcp/releases/tag/v2.0.0
[1.0.1]: https://github.com/HoYongJin/gitbook-mcp/releases/tag/v1.0.1
[1.0.0]: https://github.com/HoYongJin/gitbook-mcp/releases/tag/v1.0.0
