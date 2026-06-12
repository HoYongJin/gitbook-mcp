# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.0] - 2026-06-12

### Added

- Initial release. MCP server for GitBook built on `@gitbook/api` and
  `@modelcontextprotocol/sdk` 1.x.
- **Read tools:** `gitbook_whoami`, `gitbook_list_orgs`, `gitbook_list_spaces`,
  `gitbook_get_space`, `gitbook_list_pages`, `gitbook_get_page`
  (markdown/document), `gitbook_search` (org- or space-scoped).
- **Change-request write tools:** `gitbook_create_change_request`,
  `gitbook_import_content`, `gitbook_comment_change_request`,
  `gitbook_merge_change_request` (gated off in read-only mode).
- **Resources:** GitBook pages exposed at `gitbook://{spaceId}/{pageId}`.
- **Transports:** stdio (default) and Streamable HTTP (multi-session, bearer
  auth, DNS-rebinding protection, localhost bind).
- **Resilience:** per-request timeouts and bounded retries with full-jitter
  backoff; honors `Retry-After` and `X-RateLimit-Reset` on 429.
- **Safety:** read-only mode, token read from the environment only, secret
  redaction in logs, cursor pagination passthrough.

[Unreleased]: https://example.com/compare/v1.0.0...HEAD
[1.0.0]: https://example.com/releases/tag/v1.0.0
