#!/usr/bin/env node
// Generates src/tools/manifest.ts from the @gitbook/api type definitions.
//
// The manifest is the SINGLE SOURCE OF TRUTH for the tool surface: one row per
// API operation with its namespace, HTTP verb, tags, toolset, kind, return
// shape, and carve-out flags. Tool counts, gating, and annotations all derive
// from it — never hand-typed. Re-run after bumping @gitbook/api:
//
//   npm run generate:manifest
//
// Parsing strategy: the generated client.d.ts declares the `Api` class with
// namespaces at 4-space indent (`    spaces: {`) and methods at 8-space indent,
// each preceded by JSDoc carrying `@name`, `@tags`, `@request METHOD:/path`.
// We walk by indentation (reliable for this generated file), not brace depth.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const DTS = resolve(root, "node_modules/@gitbook/api/dist/client.d.ts");
const OUT = resolve(root, "src/tools/manifest.ts");

// ── Override tables ─────────────────────────────────────────────────────────

// Each tag group's default toolset. Per-operation overrides (below) win.
const TAG_TO_TOOLSET = {
  // core: identity + discovery + content reads + the existing write surface
  users: "core",
  spaces: "core",
  "space-content": "core",
  "space-comments": "core",
  "space-comment": "core",
  "space-embeds": "core",
  imports: "core",
  // change-requests: full review/merge loop
  "change-requests": "change-requests",
  "change-request-content": "change-requests",
  "change-request-comments": "change-requests",
  "change-requests-reviews": "change-requests",
  "change-request-reviewers": "change-requests",
  "change-request-contributors": "change-requests",
  "change-requests-links": "change-requests",
  // collections
  collections: "collections",
  "collection-permissions": "collections",
  // sites & publishing
  sites: "sites",
  "site-structure": "sites",
  "site-sections": "sites",
  "site-section-groups": "sites",
  "site-spaces": "sites",
  "site-customization": "sites",
  "site-share-links": "sites",
  "site-redirects": "sites",
  "site-publishing-auth": "sites",
  "site-preview": "sites",
  "site-permissions": "sites",
  "site-users": "sites",
  // site AI
  "site-ai": "site-ai",
  "site-ask": "site-ai",
  "organization-ask": "site-ai",
  "site-questions": "site-ai",
  "site-agent-settings": "site-ai",
  // site insights / intelligence
  "site-context": "site-insights",
  "site-insights": "site-insights",
  "site-channels": "site-insights",
  "site-ads": "site-insights",
  "site-mcp-servers": "site-insights",
  // integrations
  integrations: "integrations",
  "space-integrations": "integrations",
  // data & localization
  openapi: "data",
  "openapi-versions": "data",
  translations: "data",
  glossary: "data",
  "custom-fonts": "data",
  storage: "data",
  // git sync
  "space-git": "git",
  git: "git",
  // public / misc
  urls: "public",
  subdomains: "public",
  "custom-hostnames": "public",
  "email-domains": "public",
  system: "public",
  unknown: "public",
  // org administration (highest blast radius — opt-in, ships last)
  organizations: "org-admin",
  "organization-members": "org-admin",
  "organization-invites": "org-admin",
  teams: "org-admin",
  "team-members": "org-admin",
  sso: "org-admin",
  "space-permissions": "org-admin",
};

// Operations whose toolset differs from their tag group's default. Keyed by the
// @gitbook/api method name. The identity/discovery reads belong in `core` so the
// default surface keeps the existing 11 tools, even though their tag groups'
// admin operations live in `org-admin`.
const TOOLSET_OVERRIDE = {
  listOrganizationsForAuthenticatedUser: "core",
  getOrganizationById: "core",
  searchOrganizationContent: "core",
};

// kind override (effect-destructive POSTs that aren't DELETE).
const KIND_OVERRIDE = {
  mergeChangeRequest: "destructive",
  unpublishSite: "destructive",
};

// Grandfathered: exempt from the GITBOOK_ALLOW_DESTRUCTIVE opt-in so the
// existing default workflow is unchanged.
const LEGACY = new Set(["mergeChangeRequest"]);

// The 11 existing tools keep their hand-written handlers + grandfathered names.
// Keyed by @gitbook/api method → grandfathered tool name.
const BESPOKE = {
  getAuthenticatedUser: "gitbook_whoami",
  listOrganizationsForAuthenticatedUser: "gitbook_list_orgs",
  listSpacesInOrganizationById: "gitbook_list_spaces",
  getSpaceById: "gitbook_get_space",
  listPages: "gitbook_list_pages",
  getPageById: "gitbook_get_page",
  searchOrganizationContent: "gitbook_search",
  searchSpaceContent: "gitbook_search",
  createChangeRequest: "gitbook_create_change_request",
  startImportRun: "gitbook_import_content",
  postCommentInChangeRequest: "gitbook_comment_change_request",
  mergeChangeRequest: "gitbook_merge_change_request",
};

// Carve-outs: ops that cannot/should not be plain request→response JSON tools.
const EXCLUDE = new Set([
  // streaming (EventIterator) — incompatible with the JSON tool result shape;
  // the non-streaming equivalents (ask/recommended-questions POST) are exposed.
  "streamAskInOrganization",
  "streamRecommendedQuestionsInOrganization",
  "streamAskInSite",
  "streamRecommendedQuestionsInSite",
  "streamAiResponseInSite",
  // trivial / auth-context-only
  "updateOrganizationMemberLastSeenAt",
  "joinOrganizationWithInvite",
  "createUserNotificationsToken",
]);

// ── Parse ───────────────────────────────────────────────────────────────────

/**
 * Extract top-level parameter NAMES from a captured method signature, e.g.
 * `getPageById: (spaceId, pageId, query?, params?) => …` → ["spaceId","pageId","query","params"].
 * Depth-aware so commas inside inline `{…}` / `<…>` / `(…)` types don't split.
 */
function extractParamNames(buf) {
  const open = buf.indexOf("(");
  if (open < 0) return [];
  let depth = 0;
  let end = -1;
  for (let k = open; k < buf.length; k++) {
    const ch = buf[k];
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        end = k;
        break;
      }
    }
  }
  if (end < 0) return [];
  const argStr = buf.slice(open + 1, end);
  const parts = [];
  let d = 0;
  let cur = "";
  for (const ch of argStr) {
    if ("([{<".includes(ch)) d += 1;
    else if (")]}>".includes(ch)) d -= 1;
    if (ch === "," && d === 0) {
      parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur);
  return parts
    .map((p) => {
      const m = /^\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\??\s*:/.exec(p);
      return m ? m[1] : null;
    })
    .filter((n) => n !== null);
}

const src = readFileSync(DTS, "utf8").split("\n");

// Find the Api class body.
let start = src.findIndex((l) => /^export declare class Api</.test(l));
if (start < 0) throw new Error("Api class not found in client.d.ts");

const ops = [];
const namespaces = new Set();
let ns = null; // current namespace
let pending = null; // { name, tags, verb, path }

for (let i = start + 1; i < src.length; i++) {
  const line = src[i];

  // Namespace open: 4-space indent `name: {`
  const nsOpen = /^ {4}([A-Za-z][A-Za-z0-9]*): \{\s*$/.exec(line);
  if (nsOpen && ns === null) {
    ns = nsOpen[1];
    namespaces.add(ns);
    continue;
  }
  // Namespace close: 4-space indent `};`
  if (ns !== null && /^ {4}\};?\s*$/.test(line)) {
    ns = null;
    pending = null;
    continue;
  }
  if (ns === null) {
    // End of class body.
    if (/^\}/.test(line)) break;
    continue;
  }

  // A JSDoc block opens: start a fresh pending op. @tags/@name/@request can
  // appear in any order within the block, so we capture them as we see them.
  if (/^\s*\/\*\*/.test(line)) {
    pending = { name: null, tags: [], verb: null, path: null, summary: null };
    continue;
  }
  if (pending) {
    const mName = /^\s*\* @name (\S+)/.exec(line);
    if (mName) {
      pending.name = mName[1];
      continue;
    }
    const mSummary = /^\s*\* @summary (.+)$/.exec(line);
    if (mSummary) {
      pending.summary = mSummary[1].trim();
      continue;
    }
    const mTags = /^\s*\* @tags (.+)$/.exec(line);
    if (mTags) {
      pending.tags = mTags[1].split(",").map((t) => t.trim());
      continue;
    }
    const mReq = /^\s*\* @request ([A-Z]+):(\S+)/.exec(line);
    if (mReq) {
      pending.verb = mReq[1];
      pending.path = mReq[2];
      continue;
    }
  }

  // Method definition: 8-space indent `methodName: (` or `methodName: <T>(`
  // (arrow-function properties, possibly generic). Pair with the pending JSDoc.
  const mMethod = /^ {8}([A-Za-z][A-Za-z0-9]*)\??: (?:<[^>]*>)?\(/.exec(line);
  if (mMethod && pending && pending.verb) {
    const method = mMethod[1];
    // Accumulate the whole method signature, stopping at its terminating `;` —
    // but only when (){}[] brackets are balanced, since inline object types
    // (`query?: { shareKey?: string; }`) contain `;` mid-signature. (We ignore
    // <> so the `>` in `=>` and generics don't skew the count.) This makes both
    // the param list and the return type complete.
    const depthOf = (s) => {
      let d = 0;
      for (const ch of s) {
        if (ch === "(" || ch === "{" || ch === "[") d += 1;
        else if (ch === ")" || ch === "}" || ch === "]") d -= 1;
      }
      return d;
    };
    let buf = line;
    let depth = depthOf(line);
    let j = i;
    while (j < src.length - 1 && j < i + 200 && !(depth === 0 && /;\s*$/.test(src[j]))) {
      j += 1;
      buf += "\n" + src[j];
      depth += depthOf(src[j]);
    }
    const arrow = buf.lastIndexOf("=>");
    const ret = arrow >= 0 ? buf.slice(arrow + 2) : buf;
    let returnShape = "scalar";
    if (/EventIterator</.test(ret)) returnShape = "stream";
    else if (/HttpResponse<\s*void/.test(ret)) returnShape = "void";
    else if (/\bitems\s*:/.test(ret)) returnShape = "items";
    else if (/\bpages\s*:/.test(ret)) returnShape = "pages";

    ops.push({
      method,
      name: pending.name,
      summary: pending.summary,
      tags: pending.tags,
      verb: pending.verb,
      path: pending.path,
      namespace: ns,
      returnShape,
      params: extractParamNames(buf),
    });
    pending = null;
  }
}

// ── Classify ──────────────────────────────────────────────────────────────────

const primaryTag = (tags) => {
  // Drop modifier tags that aren't real groups.
  const mods = new Set(["critical", "links", "agents", "sites"]);
  const real = tags.filter((t) => !mods.has(t));
  return real[0] ?? tags[0] ?? "unknown";
};

const snake = (s) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();

const rows = ops.map((o) => {
  const tag = primaryTag(o.tags);
  const toolset = TOOLSET_OVERRIDE[o.method] ?? TAG_TO_TOOLSET[tag] ?? "public";
  let kind;
  if (KIND_OVERRIDE[o.method]) kind = KIND_OVERRIDE[o.method];
  else if (o.verb === "GET") kind = "read";
  else if (o.verb === "DELETE") kind = "destructive";
  else kind = "write";
  const bespoke = BESPOKE[o.method];
  const exclude = EXCLUDE.has(o.method) || o.returnShape === "stream";
  const name = bespoke ?? "gitbook_" + snake(o.name);
  // Path params, in URL order — the leading positional args every method takes.
  // Derived from the @request path so the handler factory needs no TS-signature
  // parsing: call(ns, method, [...pathParams, bodyOrQuery]).
  const pathParams = [...o.path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
  // The single body/query positional arg, if the method has one: the param that
  // is neither a path param nor the trailing RequestParams (`params`). DELETE
  // ops typically have none (the slot after path params IS `params`), so the
  // factory must NOT forward a body for them.
  const pathSet = new Set(pathParams);
  const dataArgs = o.params.filter((p) => !pathSet.has(p) && p !== "params");
  if (dataArgs.length > 1) {
    console.error(`  ! ${o.method}: multiple data args ${JSON.stringify(dataArgs)} (factory uses first)`);
  }
  const dataArg = dataArgs[0] ?? null;
  const async = /Import|Export|startImportRun/i.test(o.method) && o.verb !== "GET";
  return {
    name,
    op: o.method,
    namespace: o.namespace,
    verb: o.verb,
    path: o.path,
    summary: o.summary ?? o.name,
    pathParams,
    dataArg,
    tag,
    toolset,
    kind,
    returnShape: o.returnShape,
    ...(async ? { async: true } : {}),
    ...(bespoke ? { bespoke: true } : {}),
    ...(LEGACY.has(o.method) ? { legacy: true } : {}),
    ...(exclude ? { exclude: true } : {}),
  };
});

rows.sort((a, b) => (a.toolset + a.name).localeCompare(b.toolset + b.name));

const validNamespaces = [...namespaces].sort();

// ── Emit ────────────────────────────────────────────────────────────────────

const banner = `// AUTO-GENERATED by scripts/generate-manifest.mjs — DO NOT EDIT BY HAND.
// Run \`npm run generate:manifest\` after bumping @gitbook/api. Source of truth
// for the tool surface: counts, gating, and annotations all derive from this.
`;

const tsRow = (r) => {
  const parts = [
    `name: ${JSON.stringify(r.name)}`,
    `op: ${JSON.stringify(r.op)}`,
    `namespace: ${JSON.stringify(r.namespace)}`,
    `verb: ${JSON.stringify(r.verb)}`,
    `path: ${JSON.stringify(r.path)}`,
    `summary: ${JSON.stringify(r.summary)}`,
    `pathParams: ${JSON.stringify(r.pathParams)}`,
    `dataArg: ${JSON.stringify(r.dataArg)}`,
    `tag: ${JSON.stringify(r.tag)}`,
    `toolset: ${JSON.stringify(r.toolset)}`,
    `kind: ${JSON.stringify(r.kind)}`,
    `returnShape: ${JSON.stringify(r.returnShape)}`,
  ];
  if (r.async) parts.push("async: true");
  if (r.bespoke) parts.push("bespoke: true");
  if (r.legacy) parts.push("legacy: true");
  if (r.exclude) parts.push("exclude: true");
  return `  { ${parts.join(", ")} },`;
};

const out = `${banner}
export type ToolKind = "read" | "write" | "destructive";
export type ReturnShape = "items" | "pages" | "scalar" | "void" | "stream";

export interface ManifestRow {
  /** MCP tool name (grandfathered for the 11 legacy tools, else gitbook_<op>). */
  readonly name: string;
  /** @gitbook/api method name. */
  readonly op: string;
  /** @gitbook/api client namespace the method lives on. */
  readonly namespace: ApiNamespace;
  readonly verb: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly path: string;
  /** One-line @summary from the API spec; used as the tool description base. */
  readonly summary: string;
  /** Path-parameter names in URL order — the leading positional args to the op. */
  readonly pathParams: readonly string[];
  /** Name of the body/query positional arg, or null if the op takes none (e.g. most DELETEs). */
  readonly dataArg: string | null;
  /** Primary @tags group. */
  readonly tag: string;
  readonly toolset: string;
  readonly kind: ToolKind;
  readonly returnShape: ReturnShape;
  /** Async op with no status-poll endpoint (import/export): "started, not confirmed". */
  readonly async?: boolean;
  /** True for the 11 existing tools (hand-written handlers, not the factory). */
  readonly bespoke?: boolean;
  /** Exempt from the GITBOOK_ALLOW_DESTRUCTIVE opt-in (back-compat). */
  readonly legacy?: boolean;
  /** Carve-out: never registered (streaming / trivial / auth-only ops). */
  readonly exclude?: boolean;
}

/** Every @gitbook/api client namespace (generated from the Api class). */
export const VALID_NAMESPACES = ${JSON.stringify(validNamespaces)} as const;
export type ApiNamespace = (typeof VALID_NAMESPACES)[number];

export const MANIFEST: readonly ManifestRow[] = [
${rows.map(tsRow).join("\n")}
];
`;

writeFileSync(OUT, out);

// ── Report ──────────────────────────────────────────────────────────────────

const byToolset = {};
let excluded = 0;
for (const r of rows) {
  byToolset[r.toolset] ??= { read: 0, write: 0, destructive: 0, excluded: 0 };
  if (r.exclude) {
    byToolset[r.toolset].excluded += 1;
    excluded += 1;
  } else {
    byToolset[r.toolset][r.kind] += 1;
  }
}
// GitBook's API has 355 operations: 354 namespaced + GetApiInformation, a root
// `api.getApiInformation()` system-info call that lives on no namespace and is
// intentionally NOT exposed as a tool (low value, awkward in the namespaced
// invoker). 354 namespaced − 8 carve-outs = 346 exposed.
console.error(
  `Parsed ${ops.length} namespaced operations (+ GetApiInformation root = 355 total) across ${validNamespaces.length} namespaces.`,
);
console.error(`Namespaces: ${validNamespaces.join(", ")}`);
console.error(`Excluded (carve-outs): ${excluded}; exposed: ${ops.length - excluded}`);
console.error("Per-toolset (read/write/destructive[+excluded]):");
for (const [k, c] of Object.entries(byToolset).sort()) {
  console.error(
    `  ${k.padEnd(16)} ${c.read}r ${c.write}w ${c.destructive}d` +
      (c.excluded ? ` (+${c.excluded} excl)` : ""),
  );
}
console.error(`Wrote ${OUT}`);
