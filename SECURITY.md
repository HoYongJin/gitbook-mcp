# Security

## The GitBook token is account-wide

A GitBook personal access token carries the **full privileges of the account
that created it** — there is no per-token scoping. Treat it like a password.

- It is read **only** from the `GITBOOK_TOKEN` environment variable, never from
  a CLI argument (process arguments are visible via `ps` / `/proc` and shell
  history).
- It is **redacted** from all server logs, and logs are written to **stderr**
  only (never stdout, which carries the MCP protocol in stdio mode).
- To limit blast radius, run with `GITBOOK_READONLY=true` (or `--read-only`)
  unless you specifically need the change-request write tools.

## Transport exposure

- **stdio** (default) keeps everything on a local pipe — the token never leaves
  the process. This is the recommended mode for local IDE/CLI integrations.
- **Streamable HTTP** is for hosted/remote use. It:
  - binds to `127.0.0.1` by default,
  - enables **DNS-rebinding protection** (Host allow-list),
  - requires a **bearer token** (`GITBOOK_HTTP_AUTH_TOKEN`) when set, compared in
    constant time.
    Running the HTTP transport without `GITBOOK_HTTP_AUTH_TOKEN` is allowed only on
    a trusted local interface and logs a warning. Do **not** bind to `0.0.0.0`
    without an auth token.

## Reporting a vulnerability

Please report security issues privately to the maintainers rather than opening a
public issue.
