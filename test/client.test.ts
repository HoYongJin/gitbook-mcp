import { describe, it, expect, vi } from "vitest";
import type { GitBookAPI } from "@gitbook/api";
import { GitBookClient } from "../src/gitbook/client.js";
import { ToolInputError } from "../src/tools/shared.js";
import { makeConfig, makeLogger } from "./helpers.js";

function ok<T>(data: T) {
  return async () => ({ data });
}

function mockApi() {
  return {
    user: { getAuthenticatedUser: vi.fn(ok({ id: "u1", displayName: "Ada" })) },
    orgs: {
      listOrganizationsForAuthenticatedUser: vi.fn(
        ok({ items: [{ id: "o1" }], next: { page: "PAGE2" } }),
      ),
      listSpacesInOrganizationById: vi.fn(ok({ items: [{ id: "s1" }] })),
      searchOrganizationContent: vi.fn(ok({ items: [{ id: "hit-org" }] })),
    },
    org: { startImportRun: vi.fn(ok({ id: "run1", status: "pending" })) },
    spaces: {
      getSpaceById: vi.fn(ok({ id: "s1", title: "Docs" })),
      listPages: vi.fn(ok({ pages: [{ id: "p1" }, { id: "p2" }] })),
      getPageById: vi.fn(ok({ id: "p1", markdown: "# Hi" })),
      searchSpaceContent: vi.fn(ok({ items: [{ id: "hit-space" }] })),
      createChangeRequest: vi.fn(ok({ id: "cr1" })),
      postCommentInChangeRequest: vi.fn(ok({ id: "c1" })),
      mergeChangeRequest: vi.fn(ok({ revision: "rev1", result: "merge" })),
    },
  };
}

function makeClient(api = mockApi()) {
  const client = new GitBookClient(makeConfig(), makeLogger(), api as unknown as GitBookAPI);
  return { client, api };
}

describe("GitBookClient", () => {
  it("maps list pagination: items + nextCursor from next.page", async () => {
    const { client, api } = makeClient();
    const page = await client.listOrganizations({ limit: 50, cursor: "C0" });
    expect(page.items).toEqual([{ id: "o1" }]);
    expect(page.nextCursor).toBe("PAGE2");
    expect(api.orgs.listOrganizationsForAuthenticatedUser).toHaveBeenCalledWith({
      limit: 50,
      page: "C0",
    });
  });

  it("returns undefined nextCursor on the last page", async () => {
    const { client } = makeClient();
    const page = await client.listSpaces("o1");
    expect(page.nextCursor).toBeUndefined();
    expect(page.items).toEqual([{ id: "s1" }]);
  });

  it("listPages unwraps .pages (not paginated)", async () => {
    const { client } = makeClient();
    expect(await client.listPages("s1")).toEqual([{ id: "p1" }, { id: "p2" }]);
  });

  it("getPage forwards the requested format", async () => {
    const { client, api } = makeClient();
    await client.getPage("s1", "p1", "document");
    expect(api.spaces.getPageById).toHaveBeenCalledWith("s1", "p1", { format: "document" });
  });

  it("importContent uses the SINGULAR org namespace and normalizes the URL", async () => {
    const { client, api } = makeClient();
    const run = await client.importContent({
      orgId: "o1",
      spaceId: "s1",
      sourceUrl: "https://example.com/post",
      changeRequestId: "cr1",
      pageId: "p1",
    });
    expect(run).toEqual({ id: "run1", status: "pending" });
    expect(api.org.startImportRun).toHaveBeenCalledTimes(1);
    expect(api.org.startImportRun).toHaveBeenCalledWith("o1", {
      source: { type: "website", url: "https://example.com/post" },
      target: { space: "s1", changeRequest: "cr1", page: "p1" },
      enhance: true,
    });
  });

  it("importContent respects enhance:false", async () => {
    const { client, api } = makeClient();
    await client.importContent({
      orgId: "o1",
      spaceId: "s1",
      sourceUrl: "https://example.com/",
      enhance: false,
    });
    expect(api.org.startImportRun).toHaveBeenCalledWith(
      "o1",
      expect.objectContaining({ enhance: false }),
    );
  });

  it("searchOrganization vs searchSpace hit the correct namespaces", async () => {
    const { client, api } = makeClient();
    await client.searchOrganization("o1", "hello");
    expect(api.orgs.searchOrganizationContent).toHaveBeenCalledWith("o1", {
      query: "hello",
      limit: undefined,
      page: undefined,
    });
    await client.searchSpace("s1", "world", { limit: 5 });
    expect(api.spaces.searchSpaceContent).toHaveBeenCalledWith("s1", {
      query: "world",
      limit: 5,
      page: undefined,
    });
  });

  it("commentOnChangeRequest sends a markdown document body", async () => {
    const { client, api } = makeClient();
    await client.commentOnChangeRequest("s1", "cr1", "looks good");
    expect(api.spaces.postCommentInChangeRequest).toHaveBeenCalledWith("s1", "cr1", {
      body: { markdown: "looks good" },
    });
  });

  it("mergeChangeRequest returns the revision result", async () => {
    const { client } = makeClient();
    expect(await client.mergeChangeRequest("s1", "cr1")).toEqual({
      revision: "rev1",
      result: "merge",
    });
  });

  describe("generic invoker", () => {
    it("call() dispatches to api[ns][method](...args) and unwraps .data", async () => {
      const { client, api } = makeClient();
      const data = await client.call("spaces", "getSpaceById", ["s1"]);
      expect(data).toEqual({ id: "s1", title: "Docs" });
      expect(api.spaces.getSpaceById).toHaveBeenCalledWith("s1");
    });

    it("callList() normalizes {items, next.page} to {items, nextCursor}", async () => {
      const { client } = makeClient();
      const page = await client.callList("orgs", "listOrganizationsForAuthenticatedUser", [
        { limit: 10, page: "C0" },
      ]);
      expect(page).toEqual({ items: [{ id: "o1" }], nextCursor: "PAGE2" });
    });

    it("call() throws ToolInputError for an unknown (ns, method)", async () => {
      const { client } = makeClient();
      await expect(client.call("spaces", "noSuchMethod", [])).rejects.toBeInstanceOf(
        ToolInputError,
      );
    });
  });
});
