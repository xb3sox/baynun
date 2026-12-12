import { beforeEach, describe, expect, it, vi } from "vitest";

import { HttpException } from "@workspace/shared/utils";

import {
  fetchSallaCatalog,
  readSallaCatalogSource,
  renderSallaCatalog,
  SALLA_CATALOG_FAILURE,
} from "./catalog";

import type {
  SafeHttpDeps,
  SafeHttpRequestDispatchInput,
} from "../../core/safe-http";

const token = vi.hoisted(() => ({
  get: vi.fn<(workspaceId: string) => Promise<string>>(),
  refresh:
    vi.fn<(workspaceId: string, rejectedToken: string) => Promise<string>>(),
}));

vi.mock("./connection", () => ({
  getSallaAccessToken: token.get,
  refreshSallaAccessToken: token.refresh,
}));

/** A fake Salla API: answers by path, records every request. */
function mockSalla(
  handler: (
    url: URL,
    input: SafeHttpRequestDispatchInput,
  ) => { status: number; body: unknown },
): {
  deps: { safeHttpDeps: SafeHttpDeps };
  calls: URL[];
} {
  const calls: URL[] = [];
  return {
    calls,
    deps: {
      safeHttpDeps: {
        resolveDns: async () => [{ address: "104.18.20.10", family: 4 }],
        requestImpl: async (input: SafeHttpRequestDispatchInput) => {
          const url = new URL(input.url);
          calls.push(url);
          const { status, body } = handler(url, input);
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

const STORE = {
  status: 200,
  success: true,
  data: {
    id: 1305146709,
    name: "متجر الورد",
    email: "hello@ward.example",
    currency: "SAR",
    domain: "https://ward.example",
    description: "ورد طبيعي يوصل في نفس اليوم",
    social: { whatsapp: "+966500000000", twitter: "" },
  },
};

function product(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `Rose box ${id}`,
    sku: `RB-${id}`,
    status: "sale",
    is_available: true,
    url: `https://ward.example/rose-box/p${id}`,
    description: "<p>Twelve <b>red</b> roses.</p><script>alert(1)</script>",
    price: { amount: 120, currency: "SAR" },
    sale_price: { amount: 0, currency: "SAR" },
    categories: [{ id: 1, name: "Bouquets" }],
    brand: { id: 2, name: "Ward" },
    ...overrides,
  };
}

describe("fetchSallaCatalog", () => {
  it("reads the store and every page of products", async () => {
    const salla = mockSalla((url) => {
      if (url.pathname === "/admin/v2/store/info") {
        return { status: 200, body: STORE };
      }
      const page = Number(url.searchParams.get("page"));
      return {
        status: 200,
        body: {
          status: 200,
          success: true,
          data: page === 1 ? [product(1), product(2)] : [product(3)],
          pagination: { count: 2, total: 3, currentPage: page, totalPages: 2 },
        },
      };
    });

    const catalog = await fetchSallaCatalog("token-1", salla.deps);

    expect(catalog.store.name).toBe("متجر الورد");
    expect(catalog.products.map((p) => p.id)).toEqual(["1", "2", "3"]);
    expect(catalog.truncated).toBe(false);
    const productCalls = salla.calls.filter((url) =>
      url.pathname.endsWith("/products"),
    );
    expect(productCalls.map((url) => url.searchParams.get("page"))).toEqual([
      "1",
      "2",
    ]);
    for (const url of salla.calls) {
      expect(url.host).toBe("api.salla.dev");
    }
  });

  it("leaves hidden and deleted products out of the agent's knowledge", async () => {
    const salla = mockSalla((url) =>
      url.pathname.endsWith("/store/info")
        ? { status: 200, body: STORE }
        : {
            status: 200,
            body: {
              data: [
                product(1),
                product(2, { status: "hidden" }),
                product(3, { status: "deleted" }),
                product(4, { status: "out", is_available: false }),
              ],
              pagination: { currentPage: 1, totalPages: 1 },
            },
          },
    );

    const catalog = await fetchSallaCatalog("token-1", salla.deps);

    expect(catalog.products.map((p) => p.id)).toEqual(["1", "4"]);
  });

  it("stops at the product cap and says so", async () => {
    const salla = mockSalla((url) =>
      url.pathname.endsWith("/store/info")
        ? { status: 200, body: STORE }
        : {
            status: 200,
            body: {
              data: [product(Number(url.searchParams.get("page")))],
              pagination: { next: "https://api.salla.dev/admin/v2/products" },
            },
          },
    );

    const catalog = await fetchSallaCatalog("token-1", {
      ...salla.deps,
      maxProducts: 3,
      perPage: 1,
    });

    expect(catalog.products).toHaveLength(3);
    expect(catalog.truncated).toBe(true);
  });

  it("reads a single page whose pagination has no links (Salla sends [])", async () => {
    const salla = mockSalla((url) =>
      url.pathname.endsWith("/store/info")
        ? { status: 200, body: STORE }
        : {
            status: 200,
            body: {
              data: [product(1), product(2)],
              pagination: {
                count: 2,
                total: 2,
                perPage: 30,
                currentPage: 1,
                totalPages: 1,
                links: [],
              },
            },
          },
    );

    const catalog = await fetchSallaCatalog("token-1", salla.deps);

    expect(catalog.products.map((p) => p.id)).toEqual(["1", "2"]);
    expect(catalog.truncated).toBe(false);
  });

  it("says the read was cut short when the page cap ends it", async () => {
    // Every page is hidden products only: the cap ends the loop, not the
    // product count.
    const salla = mockSalla((url) =>
      url.pathname.endsWith("/store/info")
        ? { status: 200, body: STORE }
        : {
            status: 200,
            body: {
              data: [product(1, { status: "hidden" })],
              pagination: { next: "https://api.salla.dev/admin/v2/products" },
            },
          },
    );

    const catalog = await fetchSallaCatalog("token-1", {
      ...salla.deps,
      maxProducts: 2,
      perPage: 1,
    });

    expect(catalog.products).toEqual([]);
    expect(catalog.truncated).toBe(true);
  });

  it("reports a rejected token as a disconnected store", async () => {
    const salla = mockSalla(() => ({ status: 401, body: { success: false } }));

    await expect(fetchSallaCatalog("expired", salla.deps)).rejects.toThrow(
      SALLA_CATALOG_FAILURE.disconnected,
    );
  });

  it("reports a refused product read (missing permission) on its own", async () => {
    const salla = mockSalla((url) =>
      url.pathname.endsWith("/store/info")
        ? { status: 200, body: STORE }
        : { status: 403, body: { success: false } },
    );

    await expect(fetchSallaCatalog("token-1", salla.deps)).rejects.toThrow(
      SALLA_CATALOG_FAILURE.forbidden,
    );
  });

  it("reports any other Salla error as an unreadable store", async () => {
    const salla = mockSalla((url) =>
      url.pathname.endsWith("/store/info")
        ? { status: 200, body: STORE }
        : { status: 500, body: { success: false } },
    );

    await expect(fetchSallaCatalog("token-1", salla.deps)).rejects.toThrow(
      SALLA_CATALOG_FAILURE.unreadable,
    );
  });
});

describe("readSallaCatalogSource", () => {
  beforeEach(() => {
    token.get.mockReset();
    token.refresh.mockReset();
  });

  /** A store that answers only the given token. */
  const storeFor = (accepted: string) =>
    mockSalla((url, input) => {
      if (input.headers.authorization !== `Bearer ${accepted}`) {
        return { status: 401, body: { success: false } };
      }
      return url.pathname.endsWith("/store/info")
        ? { status: 200, body: STORE }
        : { status: 200, body: { data: [], pagination: { links: [] } } };
    });

  it("calls a workspace with no Salla tokens disconnected", async () => {
    token.get.mockRejectedValueOnce(
      new HttpException(404, { code: "salla.not_connected" }),
    );

    await expect(readSallaCatalogSource("ws-1")).rejects.toThrow(
      SALLA_CATALOG_FAILURE.disconnected,
    );
  });

  it("retries a token refresh that failed for another reason", async () => {
    token.get.mockRejectedValueOnce(new Error("socket hang up"));

    await expect(readSallaCatalogSource("ws-1")).rejects.toThrow(
      SALLA_CATALOG_FAILURE.unreadable,
    );
  });

  it("calls a refresh Salla refused (invalid_grant) disconnected", async () => {
    token.get.mockRejectedValueOnce(
      new HttpException(502, { code: "salla.token_rejected" }),
    );

    await expect(readSallaCatalogSource("ws-1")).rejects.toThrow(
      SALLA_CATALOG_FAILURE.disconnected,
    );
  });

  it("refreshes a token Salla rejects during the read, and reads once more", async () => {
    token.get.mockResolvedValueOnce("revoked-token");
    token.refresh.mockResolvedValueOnce("fresh-token");
    const salla = storeFor("fresh-token");

    const source = await readSallaCatalogSource("ws-1", salla.deps);

    expect(source.metadata).toMatchObject({ productsCount: 0 });
    expect(token.refresh).toHaveBeenCalledTimes(1);
    expect(token.refresh).toHaveBeenCalledWith("ws-1", "revoked-token");
  });

  it("calls the store disconnected when the refreshed token is rejected too", async () => {
    token.get.mockResolvedValueOnce("revoked-token");
    token.refresh.mockResolvedValueOnce("also-revoked");
    const salla = storeFor("never");

    await expect(readSallaCatalogSource("ws-1", salla.deps)).rejects.toThrow(
      SALLA_CATALOG_FAILURE.disconnected,
    );
    expect(token.refresh).toHaveBeenCalledTimes(1);
  });

  it("calls the store disconnected when Salla refuses that refresh", async () => {
    token.get.mockResolvedValueOnce("revoked-token");
    token.refresh.mockRejectedValueOnce(
      new HttpException(502, { code: "salla.token_rejected" }),
    );
    const salla = storeFor("never");

    await expect(readSallaCatalogSource("ws-1", salla.deps)).rejects.toThrow(
      SALLA_CATALOG_FAILURE.disconnected,
    );
  });
});

describe("renderSallaCatalog", () => {
  it("writes the store profile and one section per product as plain text", async () => {
    const salla = mockSalla((url) =>
      url.pathname.endsWith("/store/info")
        ? { status: 200, body: STORE }
        : {
            status: 200,
            body: {
              data: [
                product(1, { sale_price: { amount: 99, currency: "SAR" } }),
                product(2, { status: "out", is_available: false }),
              ],
            },
          },
    );
    const catalog = await fetchSallaCatalog("token-1", salla.deps);

    const markdown = renderSallaCatalog(catalog);

    expect(markdown).toContain("# متجر الورد");
    expect(markdown).toContain("ورد طبيعي يوصل في نفس اليوم");
    expect(markdown).toContain("Source: https://ward.example");
    expect(markdown).toContain("WhatsApp: +966500000000");
    expect(markdown).toContain(
      "# Rose box 1\nSource: https://ward.example/rose-box/p1",
    );
    expect(markdown).toContain("Price: 99 SAR (was 120 SAR)");
    expect(markdown).toContain("Availability: in stock");
    expect(markdown).toContain("Availability: out of stock");
    expect(markdown).toContain("Twelve red roses.");
    expect(markdown).toContain("Categories: Bouquets");
    expect(markdown).not.toContain("<");
    expect(markdown).not.toContain("alert(1)");
  });
});
