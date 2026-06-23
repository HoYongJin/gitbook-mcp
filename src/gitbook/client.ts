import { GitBookAPI } from "@gitbook/api";
import type {
  ChangeRequest,
  Comment,
  ContentImportRun,
  Organization,
  RevisionPage,
  SearchPageResult,
  SearchSpaceResult,
  Space,
  User,
} from "@gitbook/api";
import type { Config } from "../config.js";
import type { Logger } from "../logger.js";
import type { ApiNamespace } from "../tools/manifest.js";
import { SERVER_VERSION } from "../version.js";
import { ToolInputError } from "../tools/shared.js";
import { createResilientFetch } from "./resilient-fetch.js";
import { assertSafeImportUrl } from "./import-url.js";

/** A single page of a cursor-paginated GitBook list. */
export interface Page<T> {
  readonly items: T[];
  /** Opaque cursor for the next page; absent on the last page. */
  readonly nextCursor: string | undefined;
}

export interface ListParams {
  limit?: number;
  cursor?: string;
}

export interface ImportContentParams {
  orgId: string;
  spaceId: string;
  sourceUrl: string;
  changeRequestId?: string;
  pageId?: string;
  enhance?: boolean;
}

export type PageFormat = "markdown" | "document";

/**
 * Thin, typed, resilient wrapper over @gitbook/api. Exposes only the domain
 * operations the MCP tools need, normalizes cursor pagination, and centralizes
 * the namespace gotchas (import runs live on the SINGULAR `org`; list/search on
 * the PLURAL `orgs`). Inject a mock in tests.
 */
export class GitBookClient {
  private readonly api: GitBookAPI;

  constructor(
    config: Config,
    logger: Logger,
    /** Test seam: override the underlying client (e.g. a stub). */
    api?: GitBookAPI,
  ) {
    this.api =
      api ??
      new GitBookAPI({
        authToken: config.token,
        endpoint: config.endpoint,
        userAgent: `${config.userAgent}/${SERVER_VERSION}`,
        // The 0.183 client wraps `serviceBinding.fetch`; injecting our
        // resilient fetch here gives retries+timeouts to every method.
        serviceBinding: {
          fetch: createResilientFetch({
            timeoutMs: config.request.timeoutMs,
            maxRetries: config.request.maxRetries,
            maxConcurrency: config.request.maxConcurrency,
            logger: logger.child({ component: "gitbook-fetch" }),
          }),
        },
      });
  }

  // ── reads ──────────────────────────────────────────────────────────────────

  async getAuthenticatedUser(): Promise<User> {
    return (await this.api.user.getAuthenticatedUser()).data;
  }

  async listOrganizations(params: ListParams = {}): Promise<Page<Organization>> {
    const res = await this.api.orgs.listOrganizationsForAuthenticatedUser({
      limit: params.limit,
      page: params.cursor,
    });
    return { items: res.data.items, nextCursor: res.data.next?.page };
  }

  async listSpaces(orgId: string, params: ListParams = {}): Promise<Page<Space>> {
    const res = await this.api.orgs.listSpacesInOrganizationById(orgId, {
      limit: params.limit,
      page: params.cursor,
    });
    return { items: res.data.items, nextCursor: res.data.next?.page };
  }

  async getSpace(spaceId: string): Promise<Space> {
    return (await this.api.spaces.getSpaceById(spaceId)).data;
  }

  /** Page tree of the space's current revision. NOT paginated (no cursor). */
  async listPages(spaceId: string): Promise<RevisionPage[]> {
    return (await this.api.spaces.listPages(spaceId)).data.pages;
  }

  async getPage(spaceId: string, pageId: string, format: PageFormat): Promise<RevisionPage> {
    return (await this.api.spaces.getPageById(spaceId, pageId, { format })).data;
  }

  async searchOrganization(
    orgId: string,
    query: string,
    params: ListParams = {},
  ): Promise<Page<SearchSpaceResult>> {
    const res = await this.api.orgs.searchOrganizationContent(orgId, {
      query,
      limit: params.limit,
      page: params.cursor,
    });
    return { items: res.data.items, nextCursor: res.data.next?.page };
  }

  async searchSpace(
    spaceId: string,
    query: string,
    params: ListParams = {},
  ): Promise<Page<SearchPageResult>> {
    const res = await this.api.spaces.searchSpaceContent(spaceId, {
      query,
      limit: params.limit,
      page: params.cursor,
    });
    return { items: res.data.items, nextCursor: res.data.next?.page };
  }

  // ── writes (change-request workflow) ────────────────────────────────────────

  async createChangeRequest(spaceId: string, subject?: string): Promise<ChangeRequest> {
    return (await this.api.spaces.createChangeRequest(spaceId, subject ? { subject } : {})).data;
  }

  /**
   * GitBook's content-write primitive. Import runs are async and live on the
   * SINGULAR `org` namespace. Returns the initial ContentImportRun (status
   * pending/in-progress); GitBook exposes no poll endpoint.
   */
  async importContent(params: ImportContentParams): Promise<ContentImportRun> {
    return (
      await this.api.org.startImportRun(params.orgId, {
        // Scheme/credential validation + normalize: http(s) only, reject embedded
        // credentials. (Internal-target/SSRF protection is GitBook-side; it performs the fetch.)
        source: { type: "website", url: assertSafeImportUrl(params.sourceUrl) },
        target: {
          space: params.spaceId,
          changeRequest: params.changeRequestId,
          page: params.pageId,
        },
        enhance: params.enhance ?? true,
      })
    ).data;
  }

  async commentOnChangeRequest(
    spaceId: string,
    changeRequestId: string,
    markdown: string,
    page?: string,
  ): Promise<Comment> {
    return (
      await this.api.spaces.postCommentInChangeRequest(spaceId, changeRequestId, {
        body: { markdown },
        ...(page ? { page } : {}),
      })
    ).data;
  }

  async mergeChangeRequest(
    spaceId: string,
    changeRequestId: string,
  ): Promise<{ revision: string; result: "merge" | "conflicts" }> {
    return (await this.api.spaces.mergeChangeRequest(spaceId, changeRequestId)).data;
  }

  // ── generic invoker (manifest-driven tools) ─────────────────────────────────

  /**
   * Generic pass-through for the operations not worth a bespoke method. Calls
   * `api[ns][method](...args)` and unwraps `HttpResponse.data`. Every call still
   * flows through the injected resilient-fetch (retries/timeout/concurrency,
   * idempotency-aware) because that lives on the api's serviceBinding — nothing
   * here bypasses it. The `(ns, method)` pair is manifest-validated and covered
   * by a contract test, so the not-a-function guard is purely defensive.
   */
  async call<T = unknown>(ns: ApiNamespace, method: string, args: readonly unknown[]): Promise<T> {
    const namespace = (this.api as unknown as Record<string, Record<string, unknown>>)[ns];
    const fn = namespace?.[method];
    if (typeof fn !== "function") {
      throw new ToolInputError(`Unknown GitBook operation ${ns}.${method}`);
    }
    // The client's methods are arrow-function properties (no `this` binding to
    // preserve), so a spread call is equivalent to apply and accepts readonly args.
    const res = (await (fn as (...a: unknown[]) => Promise<{ data: T }>)(...args)) as { data: T };
    return res.data;
  }

  /**
   * Like `call`, but normalizes a cursor-paginated `{ items, next.page }` list
   * response to `Page<T>`. Only for ops the manifest marks `returnShape:"items"`.
   */
  async callList<T = unknown>(
    ns: ApiNamespace,
    method: string,
    args: readonly unknown[],
  ): Promise<Page<T>> {
    const data = await this.call<{ items: T[]; next?: { page?: string } }>(ns, method, args);
    return { items: data.items, nextCursor: data.next?.page };
  }
}
