/**
 * Scheme + credential validation for any URL we hand to GitBook to fetch
 * server-side: the `gitbook_import_content` source URL, and (when those toolsets
 * ship) git import/export URLs and site context-connection website URLs. We
 * require http(s) and forbid embedded credentials (`user:pass@`): the former
 * blocks non-web schemes (file:, gopher:, …); the latter stops a third-party
 * credential the user pasted into the URL from being echoed back (GitBook
 * returns the source URL in its response, which the tool surfaces to the model).
 *
 * NOTE — this is NOT a full SSRF guard. This process never resolves or fetches
 * the URL; GitBook does, server-side. So protection against internal / loopback
 * / cloud-metadata targets (127.0.0.1, 169.254.169.254, etc.) is GitBook's
 * responsibility, not something a host/IP denylist here could enforce.
 *
 * `isSafeFetchUrl` is the zod-refinement form (a bad value becomes a clean
 * validation error); `assertSafeFetchUrl` is the throwing/normalizing form used
 * in the client as defense-in-depth. `isSafeImportUrl` / `assertSafeImportUrl`
 * are the import_content-specific aliases kept for back-compat.
 */

export class ImportUrlError extends Error {
  override readonly name = "ImportUrlError";
}

/** Predicate form for zod `.refine`. http(s) only, no embedded credentials. */
export function isSafeFetchUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  return true;
}

/** Throwing/normalizing form. `label` names the offending field in errors. */
export function assertSafeFetchUrl(raw: string, label = "url"): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ImportUrlError(`${label} is not a valid URL.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ImportUrlError(
      `${label} must use http(s); got scheme "${url.protocol.replace(":", "")}".`,
    );
  }
  if (url.username !== "" || url.password !== "") {
    throw new ImportUrlError(`${label} must not contain embedded credentials (user:pass@).`);
  }
  return url.toString();
}

/** Back-compat alias used as the `import_content` source-URL zod refinement. */
export const isSafeImportUrl = isSafeFetchUrl;

/** Back-compat throwing form for `import_content` (labels errors "sourceUrl"). */
export function assertSafeImportUrl(raw: string): string {
  return assertSafeFetchUrl(raw, "sourceUrl");
}
