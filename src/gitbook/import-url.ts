/**
 * Scheme + credential validation for the `gitbook_import_content` source URL.
 * We require http(s) and forbid embedded credentials (`user:pass@`): the former
 * blocks non-web schemes (file:, gopher:, …); the latter stops a third-party
 * credential the user pasted into the URL from being echoed back (GitBook
 * returns the source URL in the import run, which the tool surfaces to the model).
 *
 * NOTE — this is NOT a full SSRF guard. This process never resolves or fetches
 * the URL; GitBook does, server-side. So protection against internal / loopback
 * / cloud-metadata targets (127.0.0.1, 169.254.169.254, etc.) is GitBook's
 * responsibility, not something a host/IP denylist here could enforce.
 *
 * `isSafeImportUrl` is used as a zod refinement at the tool boundary (so a bad
 * value becomes a clean validation error), and `assertSafeImportUrl` is used in
 * the client as defense-in-depth and to normalize the URL.
 */

export class ImportUrlError extends Error {
  override readonly name = "ImportUrlError";
}

/** Predicate form for zod `.refine`. Returns false for any unsafe/invalid URL. */
export function isSafeImportUrl(raw: string): boolean {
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

/** Throwing/normalizing form for the client. Returns the normalized URL string. */
export function assertSafeImportUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ImportUrlError("sourceUrl is not a valid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ImportUrlError(
      `sourceUrl must use http(s); got scheme "${url.protocol.replace(":", "")}".`,
    );
  }
  if (url.username !== "" || url.password !== "") {
    throw new ImportUrlError("sourceUrl must not contain embedded credentials (user:pass@).");
  }
  return url.toString();
}
