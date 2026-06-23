/**
 * Toolset keys — the gating groups a user enables via `GITBOOK_TOOLSETS`. Every
 * row in the generated manifest carries a `toolset` that is one of these keys.
 *
 * `core` + `change-requests` are enabled by DEFAULT (≈ the original 11 tools plus
 * the change-request review/merge loop); everything else is opt-in. The `all`
 * sentinel (handled in config) enables every key. Keeping the default surface
 * small avoids flooding `tools/list` with hundreds of schemas and keeps the
 * model's tool-selection sharp.
 *
 * This list is the source of truth for config validation; a conformance test
 * asserts every manifest `toolset` is one of these keys (no orphans).
 */
export const TOOLSET_KEYS = [
  "core",
  "change-requests",
  "collections",
  "sites",
  "site-ai",
  "site-insights",
  "integrations",
  "data",
  "git",
  "public",
  "org-admin",
] as const;

export type ToolsetKey = (typeof TOOLSET_KEYS)[number];

/** Enabled when `GITBOOK_TOOLSETS` is unset/empty — keeps back-compat with the 11-tool server. */
export const DEFAULT_TOOLSETS: readonly ToolsetKey[] = ["core", "change-requests"];
