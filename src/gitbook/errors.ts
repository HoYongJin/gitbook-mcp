/**
 * Error classification for the GitBook API. Turns a thrown error (a
 * @gitbook/api `GitBookAPIError`, an aborted/timed-out request, or any other
 * failure) into a stable, non-leaky shape the tool layer can surface to the
 * model as an `isError` result. The raw token is never included.
 */

export type ErrorKind =
  | "auth" // 401
  | "forbidden" // 403
  | "not_found" // 404
  | "conflict" // 409
  | "rate_limit" // 429
  | "validation" // 400
  | "server" // 5xx
  | "timeout" // request aborted by our timeout
  | "network" // transport-level failure
  | "unknown";

export interface ClassifiedError {
  readonly kind: ErrorKind;
  readonly status: number | undefined;
  /** Safe, human-readable message (no secrets). */
  readonly message: string;
  /** Whether a retry could plausibly succeed (informational; the fetch layer already retried). */
  readonly retryable: boolean;
}

/** Duck-typed shape of @gitbook/api's GitBookAPIError (instanceof is unreliable across copies). */
interface GitBookApiErrorLike {
  name: string;
  code: number;
  errorMessage?: string;
  message?: string;
}

function isGitBookApiError(err: unknown): err is GitBookApiErrorLike {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { name?: unknown }).name === "GitBookAPIError" &&
    typeof (err as { code?: unknown }).code === "number"
  );
}

function kindForStatus(status: number): ErrorKind {
  switch (status) {
    case 400:
      return "validation";
    case 401:
      return "auth";
    case 403:
      return "forbidden";
    case 404:
      return "not_found";
    case 409:
      return "conflict";
    case 429:
      return "rate_limit";
    default:
      return status >= 500 ? "server" : "unknown";
  }
}

const FRIENDLY: Record<ErrorKind, string> = {
  auth: "Authentication failed — check GITBOOK_TOKEN (it may be invalid or revoked).",
  forbidden: "The token lacks permission for this resource.",
  not_found: "The requested resource was not found.",
  conflict:
    "The request conflicts with the current state (e.g. the change request was already merged).",
  rate_limit: "GitBook rate limit hit; the request was retried but kept being throttled.",
  validation: "The request was rejected as invalid — check the arguments.",
  server: "GitBook returned a server error.",
  timeout: "The request to GitBook timed out.",
  network: "Could not reach the GitBook API (network error).",
  unknown: "The GitBook API request failed.",
};

export function classifyError(err: unknown): ClassifiedError {
  if (isGitBookApiError(err)) {
    const status = err.code;
    const kind = kindForStatus(status);
    const detail = err.errorMessage ?? err.message ?? "";
    return {
      kind,
      status,
      message: detail ? `${FRIENDLY[kind]} (${detail})` : FRIENDLY[kind],
      retryable: kind === "rate_limit" || kind === "server",
    };
  }

  if (err instanceof Error) {
    // Our own deliberate validation errors (import-URL guard; tool input guards
    // like search's orgId/spaceId mutual-exclusion). Preserve their message —
    // these are written FOR the model and must reach it verbatim, not be flattened
    // to the generic "unknown" string.
    if (err.name === "ImportUrlError" || err.name === "ToolInputError") {
      return { kind: "validation", status: undefined, message: err.message, retryable: false };
    }
    // AbortError from our timeout controller.
    if (err.name === "AbortError" || err.name === "TimeoutError") {
      return { kind: "timeout", status: undefined, message: FRIENDLY.timeout, retryable: true };
    }
    // Node fetch failures surface as TypeError("fetch failed") with a `.cause`.
    if (
      err.name === "TypeError" ||
      /fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT/.test(err.message)
    ) {
      return { kind: "network", status: undefined, message: FRIENDLY.network, retryable: true };
    }
  }

  return { kind: "unknown", status: undefined, message: FRIENDLY.unknown, retryable: false };
}

/** A single-line safe summary, e.g. for a tool's isError text. */
export function describeError(err: unknown): string {
  const c = classifyError(err);
  return c.status ? `[${c.status} ${c.kind}] ${c.message}` : `[${c.kind}] ${c.message}`;
}
