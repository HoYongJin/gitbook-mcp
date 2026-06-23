#!/usr/bin/env node
/**
 * Dev-only LIVE smoke test against the real GitBook API. Drives the built server
 * (dist/index.js) through a real MCP client over stdio and exercises the read
 * tools (and, with --write, a NON-DESTRUCTIVE draft change-request).
 *
 * NOT shipped to npm (scripts/ is excluded by package.json "files").
 *
 * The token is read from the ENVIRONMENT only — never an argument (process args
 * leak via `ps`/shell history). Run it so the token stays in YOUR shell:
 *
 *   GITBOOK_TOKEN=gb_api_xxx node scripts/live-smoke.mjs            # read-only checks
 *   GITBOOK_TOKEN=gb_api_xxx node scripts/live-smoke.mjs --write    # + draft CR + comment (no import, no merge)
 *
 * Read-only runs spawn the server with GITBOOK_READONLY=true so it is impossible
 * to mutate anything. --write creates a DRAFT change request and a comment, then
 * STOPS before import/merge — nothing is ever published.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const BIN = resolve(repoRoot, "dist/index.js");
const writeMode = process.argv.includes("--write");

const TOKEN = process.env.GITBOOK_TOKEN;
if (!TOKEN) {
  console.error("Set GITBOOK_TOKEN in the environment (never as a CLI argument).");
  process.exit(2);
}

// Mirror the server's redaction invariant for anything we print.
const scrub = (s) =>
  typeof s === "string" && TOKEN.length >= 6 ? s.split(TOKEN).join("[REDACTED]") : s;

let pass = 0;
let fail = 0;
const lines = [];
const ok = (name, detail) => {
  pass++;
  lines.push(`  PASS  ${name}${detail ? " — " + detail : ""}`);
};
const bad = (name, detail) => {
  fail++;
  lines.push(`  FAIL  ${name}${detail ? " — " + scrub(detail) : ""}`);
};
const note = (msg) => lines.push(`  ..    ${msg}`);

async function callJson(client, name, args) {
  const res = await client.callTool({ name, arguments: args ?? {} });
  const text = res.content?.find((c) => c.type === "text")?.text ?? "";
  if (res.isError) throw new Error(scrub(text) || `${name} returned isError`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Collect document-type pages (skipping groups/links) depth-first. */
function collectDocPages(pages, out = []) {
  for (const p of pages ?? []) {
    if (!p || typeof p !== "object") continue;
    const isDoc = p.type === "document" || p.kind === "document" || (!p.type && !p.kind && p.id);
    if (isDoc && typeof p.id === "string") out.push(p);
    if (Array.isArray(p.pages)) collectDocPages(p.pages, out);
  }
  return out;
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [BIN],
  cwd: repoRoot,
  // Token flows to the child; read-only unless --write so we cannot mutate.
  env: { ...process.env, ...(writeMode ? {} : { GITBOOK_READONLY: "true" }) },
  stderr: "inherit", // server logs (token-redacted) stream to your terminal
});
const client = new Client({ name: "live-smoke", version: "0.0.0" });

try {
  await client.connect(transport);
  ok("connect + initialize");

  const { tools } = await client.listTools();
  ok("tools/list", `${tools.length} tools (${writeMode ? "read+write" : "read-only"})`);

  const me = await callJson(client, "gitbook_whoami");
  ok("gitbook_whoami", `user=${me.displayName ?? me.email ?? me.id ?? "?"}`);

  const orgs = await callJson(client, "gitbook_list_orgs", { limit: 5 });
  const org = orgs.items?.[0];
  if (!org) {
    bad("gitbook_list_orgs", "no organizations visible to this token");
    throw new Error("cannot continue without an organization");
  }
  ok("gitbook_list_orgs", `${orgs.items.length} org(s); first="${org.title ?? org.id}"`);

  const spaces = await callJson(client, "gitbook_list_spaces", { orgId: org.id, limit: 5 });
  const space = spaces.items?.[0];
  if (!space) {
    bad("gitbook_list_spaces", "no spaces in the first org");
    throw new Error("cannot continue without a space");
  }
  ok("gitbook_list_spaces", `${spaces.items.length} space(s); first="${space.title ?? space.id}"`);

  const full = await callJson(client, "gitbook_get_space", { spaceId: space.id });
  ok("gitbook_get_space", `title="${full.title ?? full.id}"`);

  const pagesRes = await callJson(client, "gitbook_list_pages", { spaceId: space.id });
  const docPages = collectDocPages(pagesRes.pages);
  ok("gitbook_list_pages", `${docPages.length} document page(s)`);

  const firstPage = docPages[0];
  if (firstPage) {
    const page = await callJson(client, "gitbook_get_page", {
      spaceId: space.id,
      pageId: firstPage.id,
      format: "markdown",
    });
    ok("gitbook_get_page", `${(page.markdown ?? "").length} chars of markdown`);

    const r = await client.readResource({ uri: `gitbook://${space.id}/${firstPage.id}` });
    ok("resource gitbook://{spaceId}/{pageId}", `${r.contents?.[0]?.text?.length ?? 0} chars`);
  } else {
    note("gitbook_get_page / resource — skipped (no document page found)");
  }

  const search = await callJson(client, "gitbook_search", { orgId: org.id, query: "the", limit: 3 });
  ok("gitbook_search (org-scoped)", `${search.items?.length ?? 0} result(s)`);

  if (writeMode) {
    const cr = await callJson(client, "gitbook_create_change_request", {
      spaceId: space.id,
      subject: "live-smoke test (draft — safe to delete, do NOT merge)",
    });
    ok("gitbook_create_change_request", `cr=${cr.id} (DRAFT — nothing published)`);

    await callJson(client, "gitbook_comment_change_request", {
      spaceId: space.id,
      changeRequestId: cr.id,
      body: "Automated live-smoke comment. This change request was not merged.",
    });
    ok("gitbook_comment_change_request", "comment posted on the draft CR");
    note(`write test stopped before import/merge — NOTHING was published.`);
    note(`delete the draft change request "${cr.id}" in GitBook if you don't want it.`);
  } else {
    note("write tools not exercised (read-only). Re-run with --write for a draft-CR test.");
  }
} catch (err) {
  bad("live smoke aborted", err?.message ?? String(err));
} finally {
  console.log("\n" + lines.join("\n"));
  console.log(`\n${fail === 0 ? "RESULT: PASS" : "RESULT: FAIL"} — ${pass} passed, ${fail} failed\n`);
  await client.close().catch(() => {});
  process.exit(fail === 0 ? 0 : 1);
}
