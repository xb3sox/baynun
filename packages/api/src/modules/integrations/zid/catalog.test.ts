import { beforeEach, describe, expect, it, vi } from "vitest";

import { HttpException } from "@workspace/shared/utils";

import {
  fetchZidCatalog,
  readZidCatalogSource,
  renderZidCatalog,
  ZID_CATALOG_FAILURE,
} from "./catalog";

import type {
  SafeHttpDeps,
  SafeHttpRequestDispatchInput,
} from "../../core/safe-http";
import type { ZidCredentials } from "./service";

const token = vi.hoisted(() => ({
  get: vi.fn<(workspaceId: string) => Promise<ZidCredentials>>(),
  refresh:
    vi.fn<
      (
        workspaceId: string,
        rejected: Pick<ZidCredentials, "authorization">,
      ) => Promise<ZidCredentials>
    >(),
}));

vi.mock("./connection", () => ({
  getZidCredentials: token.get,
  refreshZidCredentials: token.refresh,
}));

const CREDENTIALS: ZidCredentials = {
  authorization: "auth-1",
  managerToken: "manager-1",
  storeId: "3",
};

/** A fake Zid API: answers by request, records every request. */
function mockZid(
  handler: (
    url: URL,
    input: SafeHttpRequestDispatchInput,
  ) => { status: number; body: unknown },
): {
  deps: { safeHttpDeps: SafeHttpDeps };
  calls: SafeHttpRequestDispatchInput[];
} {
  const calls: SafeHttpRequestDispatchInput[] = [];
  return {
    calls,
    deps: {
      safeHttpDeps: {
        resolveDns: async () => [{ address: "104.18.20.10", family: 4 }],
        requestImpl: async (input: SafeHttpRequestDispatchInput) => {
          calls.push(input);
          const { status, body } = handler(new URL(input.url), input);
          return {
            status,
            headers: { "content-type": "application/json" },
            bodyBuffer: Buffer.from(JSON.stringify(body)),
          };
        },
      },
    },
  };
}

const PROFILE = {
  status: "object",
  user: {
    id: 1,
    store: { id: 3, title: "متجر الورد", url: "https://ward.zid.store/" },
  },
};

function product(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `uuid-${id}`,
    name: { ar: `بوكس ورد ${id}`, en: `Rose box ${id}` },
    sku: `RB-${id}`,
    price: 120,
    sale_price: null,
    currency: "SAR",
    quantity: 4,
    is_infinite: false,
    is_draft: false,
    html_url: `https://ward.zid.store/products/rose-${id}`,
    description: { ar: "<p>ورد أحمر</p>", en: "<p>Red roses</p>" },
    categories: [{ id: "1", name: { ar: "ورد", en: "Flowers" } }],
    store_id: 3,
    ...overrides,
  };
}

/** Pages of `products`, `pageSize` each, with Zid's plain-http `next`. */
function storeWith(products: unknown[], pageSize: number) {
  return (url: URL) => {
    if (url.pathname === "/v1/managers/account/profile") {
      return { status: 200, body: PROFILE };
    }
    if (url.pathname === "/v1/products/") {
      const page = Number(url.searchParams.get("page") ?? 1);
      const results = products.slice((page - 1) * pageSize, page * pageSize);
      const hasNext = page * pageSize < products.length;
      return {
        status: 200,
        body: {
          count: products.length,
          next: hasNext
            ? `http://api.zid.sa/v1/products/?page=${page + 1}&page_size=${pageSize}`
            : null,
          previous: null,
          results,
        },
      };
    }
    return { status: 404, body: {} };
  };
}

describe("fetchZidCatalog", () => {
  it("reads the store and every page of products with the store headers", async () => {
    const zid = mockZid(
      storeWith(
        [1, 2, 3].map((id) => product(id)),
        2,
      ),
    );
    const catalog = await fetchZidCatalog(CREDENTIALS, {
      ...zid.deps,
      pageSize: 2,
    });
    expect(catalog.store).toEqual({
      id: "3",
      name: "متجر الورد",
      url: "https://ward.zid.store/",
      email: null,
    });
    expect(catalog.products.map((item) => item.id)).toEqual([
      "uuid-1",
      "uuid-2",
      "uuid-3",
    ]);
    expect(catalog.truncated).toBe(false);
    const pages = zid.calls.filter((call) =>
      call.url.pathname.startsWith("/v1/products"),
    );
    // Pages are counted, never followed: Zid's `next` is plain http.
    expect(pages.map((call) => call.url.toString())).toEqual([
      "https://api.zid.sa/v1/products/?page=1&page_size=2",
      "https://api.zid.sa/v1/products/?page=2&page_size=2",
    ]);
    expect(pages[0]?.headers).toMatchObject({
      authorization: "Bearer auth-1",
      "x-manager-token": "manager-1",
      "store-id": "3",
      role: "Manager",
    });
  });

  it("leaves drafts and unpublished products out of the agent's knowledge", async () => {
    const zid = mockZid(
      storeWith(
        [
          product(1),
          product(2, { is_draft: true }),
          product(3, { is_published: false }),
        ],
        10,
      ),
    );
    const catalog = await fetchZidCatalog(CREDENTIALS, zid.deps);
    expect(catalog.products.map((item) => item.id)).toEqual(["uuid-1"]);
  });

  it("stops at the product cap and says so", async () => {
    const zid = mockZid(
      storeWith(
        [1, 2, 3, 4, 5].map((id) => product(id)),
        2,
      ),
    );
    const catalog = await fetchZidCatalog(CREDENTIALS, {
      ...zid.deps,
      pageSize: 2,
      maxProducts: 3,
    });
    expect(catalog.products).toHaveLength(3);
    expect(catalog.truncated).toBe(true);
  });

  it("reports a rejected token as a disconnected store", async () => {
    const zid = mockZid(() => ({ status: 401, body: {} }));
    await expect(fetchZidCatalog(CREDENTIALS, zid.deps)).rejects.toThrow(
      ZID_CATALOG_FAILURE.disconnected,
    );
  });

  it("reports a refused product read (missing permission) on its own", async () => {
    const zid = mockZid((url) =>
      url.pathname === "/v1/managers/account/profile"
        ? { status: 200, body: PROFILE }
        : { status: 403, body: {} },
    );
    await expect(fetchZidCatalog(CREDENTIALS, zid.deps)).rejects.toThrow(
      ZID_CATALOG_FAILURE.forbidden,
    );
  });

  it("reports any other Zid error as an unreadable store", async () => {
    const zid = mockZid(() => ({ status: 500, body: {} }));
    await expect(fetchZidCatalog(CREDENTIALS, zid.deps)).rejects.toThrow(
      ZID_CATALOG_FAILURE.unreadable,
    );
  });
});

describe("readZidCatalogSource", () => {
  beforeEach(() => {
    token.get.mockReset();
    token.refresh.mockReset();
  });

  it("calls a workspace with no Zid tokens disconnected", async () => {
    token.get.mockRejectedValue(
      new HttpException(404, { code: "zid.not_connected", message: "none" }),
    );
    await expect(readZidCatalogSource("ws")).rejects.toThrow(
      ZID_CATALOG_FAILURE.disconnected,
    );
  });

  it("retries a token refresh that failed for another reason", async () => {
    token.get.mockRejectedValue(
      new HttpException(502, {
        code: "zid.token_request_failed",
        message: "down",
      }),
    );
    await expect(readZidCatalogSource("ws")).rejects.toThrow(
      ZID_CATALOG_FAILURE.unreadable,
    );
  });

  it("refreshes tokens Zid rejects during the read, and reads once more", async () => {
    token.get.mockResolvedValue(CREDENTIALS);
    token.refresh.mockResolvedValue({
      ...CREDENTIALS,
      authorization: "auth-2",
    });
    const zid = mockZid((url, input) =>
      input.headers.authorization === "Bearer auth-2"
        ? storeWith([product(1)], 10)(url)
        : { status: 401, body: {} },
    );
    const read = await readZidCatalogSource("ws", zid.deps);
    expect(token.refresh).toHaveBeenCalledWith("ws", CREDENTIALS);
    expect(read.metadata).toMatchObject({
      contentType: "text/markdown",
      productsCount: 1,
      pagesCount: 2,
      origin: "https://ward.zid.store/",
      siteTitle: "متجر الورد",
    });
  });

  it("calls the store disconnected when Zid refuses that refresh", async () => {
    token.get.mockResolvedValue(CREDENTIALS);
    token.refresh.mockRejectedValue(
      new HttpException(502, { code: "zid.token_rejected", message: "no" }),
    );
    const zid = mockZid(() => ({ status: 401, body: {} }));
    await expect(readZidCatalogSource("ws", zid.deps)).rejects.toThrow(
      ZID_CATALOG_FAILURE.disconnected,
    );
  });
});

describe("renderZidCatalog", () => {
  it("writes the store and one section per product in Arabic and English", async () => {
    const zid = mockZid(
      storeWith(
        [
          product(1, { sale_price: 99 }),
          product(2, { quantity: 0, description: "Plain text only" }),
        ],
        10,
      ),
    );
    const text = renderZidCatalog(await fetchZidCatalog(CREDENTIALS, zid.deps));
    expect(text).toContain("# متجر الورد\nSource: https://ward.zid.store/");
    expect(text).toContain(
      "# بوكس ورد 1 / Rose box 1\nSource: https://ward.zid.store/products/rose-1",
    );
    expect(text).toContain("Price: 99 SAR (was 120 SAR)");
    expect(text).toContain("Availability: out of stock");
    expect(text).toContain("Categories: ورد / Flowers");
    expect(text).toContain("ورد أحمر\n\nRed roses");
    expect(text).toContain("Plain text only");
    expect(text).not.toContain("<p>");
  });
});
