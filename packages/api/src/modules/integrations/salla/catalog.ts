import * as z from "zod";

import { HttpException } from "@workspace/shared/utils";

import { htmlToText } from "../../channels/email/parse";
import { safeHttpRequest } from "../../core/safe-http";
import { getSallaAccessToken, refreshSallaAccessToken } from "./connection";
import { parseJson, SALLA_API_BASE, SALLA_API_HOST } from "./service";

import type { SafeHttpDeps } from "../../core/safe-http";

/**
 * The store's catalog as a knowledge source (issue #99): the store profile
 * (`GET /store/info`) and every product a customer can see
 * (`GET /products`), as one markdown document the worker indexes like a
 * website reading. Hidden and deleted products are left out, so the agent
 * never mentions what the store does not sell.
 *
 * Salla's Merchant API has no endpoint for the storefront's own pages
 * (about, return policy): those are read as a website source instead.
 */

/** Stable failure messages; failure-reason.ts passes them on to the UI. */
export const SALLA_CATALOG_FAILURE = {
  disconnected: "Salla store is not connected",
  // 403: the app lacks `products.read` (e.g. installed before it was added).
  forbidden: "Salla store did not allow reading its products",
  unreadable: "Salla store could not be read",
} as const;

/** Products a single sync reads at most (the storage quota still applies). */
export const SALLA_MAX_PRODUCTS = 2000;
const DEFAULT_PER_PAGE = 30;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_PAGE_BYTES = 4 * 1024 * 1024;
const MAX_DESCRIPTION_CHARS = 4000;
const HIDDEN_STATUSES = new Set(["hidden", "deleted"]);

export interface SallaStoreProfile {
  name: string | null;
  description: string | null;
  domain: string | null;
  email: string | null;
  social: Record<string, string>;
}

export interface SallaCatalogProduct {
  id: string;
  name: string;
  url: string | null;
  description: string;
  price: number | null;
  salePrice: number | null;
  currency: string | null;
  isAvailable: boolean;
  sku: string | null;
  categories: string[];
  brand: string | null;
}

export interface SallaCatalog {
  store: SallaStoreProfile;
  products: SallaCatalogProduct[];
  /** More products were listed than one sync reads. */
  truncated: boolean;
}

export interface SallaCatalogDeps {
  safeHttpDeps?: SafeHttpDeps;
  signal?: AbortSignal;
  maxProducts?: number;
  perPage?: number;
}

const idSchema = z.union([z.number(), z.string()]).transform(String);
const moneySchema = z
  .object({ amount: z.coerce.number(), currency: z.string().optional() })
  .loose()
  .nullable()
  .optional()
  .catch(null);
const optionalText = z.string().nullable().optional().catch(null);

const storeInfoSchema = z
  .object({
    data: z
      .object({
        name: optionalText,
        description: optionalText,
        domain: optionalText,
        email: optionalText,
        social: z
          .record(z.string(), z.unknown())
          .nullable()
          .optional()
          .catch(null),
      })
      .loose(),
  })
  .loose();

const productSchema = z
  .object({
    id: idSchema,
    name: z.string(),
    sku: optionalText,
    status: optionalText,
    is_available: z.boolean().nullable().optional().catch(null),
    url: optionalText,
    urls: z
      .object({ customer: optionalText })
      .loose()
      .nullable()
      .optional()
      .catch(null),
    description: optionalText,
    price: moneySchema,
    sale_price: moneySchema,
    categories: z
      .array(z.object({ name: z.string() }).loose())
      .nullable()
      .optional()
      .catch(null),
    brand: z
      .object({ name: optionalText })
      .loose()
      .nullable()
      .optional()
      .catch(null),
  })
  .loose();

const productsPageSchema = z
  .object({
    data: z.array(z.unknown()),
    pagination: z
      .object({
        currentPage: z.number().optional(),
        totalPages: z.number().optional(),
        next: z.string().nullable().optional().catch(null),
        // Salla sends `links: []` when there is no next or previous page.
        links: z
          .object({ next: z.string().nullable().optional() })
          .loose()
          .nullable()
          .optional()
          .catch(null),
      })
      .loose()
      .nullable()
      .optional()
      .catch(null),
  })
  .loose();

async function getSalla(
  accessToken: string,
  path: string,
  deps: SallaCatalogDeps,
): Promise<Buffer> {
  let response: Awaited<ReturnType<typeof safeHttpRequest>>;
  try {
    response = await safeHttpRequest(
      {
        url: `${SALLA_API_BASE}${path}`,
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${accessToken}`,
        },
        requireHttps: true,
        allowedHosts: [SALLA_API_HOST],
        maxRedirects: 0,
        sameOriginOnly: true,
        timeoutMs: REQUEST_TIMEOUT_MS,
        maxBytes: MAX_PAGE_BYTES,
      },
      deps.safeHttpDeps,
    );
  } catch (error) {
    throw new Error(SALLA_CATALOG_FAILURE.unreadable, { cause: error });
  }
  if (response.status === 401) {
    throw new Error(SALLA_CATALOG_FAILURE.disconnected);
  }
  if (response.status === 403) {
    throw new Error(SALLA_CATALOG_FAILURE.forbidden);
  }
  if (response.status !== 200) {
    throw new Error(SALLA_CATALOG_FAILURE.unreadable);
  }
  return response.bodyBuffer;
}

function plainText(raw: string | null | undefined, max: number): string {
  if (!raw) return "";
  return htmlToText(raw).slice(0, max).trim();
}

function toProduct(raw: unknown): SallaCatalogProduct | null {
  const parsed = productSchema.safeParse(raw);
  if (!parsed.success) return null;
  const product = parsed.data;
  if (HIDDEN_STATUSES.has(product.status ?? "")) return null;
  const price = product.price?.amount ?? null;
  const sale = product.sale_price?.amount ?? null;
  return {
    id: product.id,
    name: plainText(product.name, 300),
    url: product.urls?.customer ?? product.url ?? null,
    description: plainText(product.description, MAX_DESCRIPTION_CHARS),
    price,
    // Salla sends a zero sale price when there is no sale.
    salePrice:
      sale !== null && sale > 0 && (price === null || sale < price)
        ? sale
        : null,
    currency: product.price?.currency ?? product.sale_price?.currency ?? null,
    isAvailable: product.status !== "out" && product.is_available !== false,
    sku: product.sku || null,
    categories: (product.categories ?? [])
      .map((category) => plainText(category.name, 100))
      .filter(Boolean),
    brand: plainText(product.brand?.name, 100) || null,
  };
}

/** Reads the store profile and its visible products from the Salla API. */
export async function fetchSallaCatalog(
  accessToken: string,
  deps: SallaCatalogDeps = {},
): Promise<SallaCatalog> {
  const info = parseJson(
    await getSalla(accessToken, "/store/info", deps),
    storeInfoSchema,
  );
  if (!info) throw new Error(SALLA_CATALOG_FAILURE.unreadable);
  const social = Object.fromEntries(
    Object.entries(info.data.social ?? {}).flatMap(([key, value]) =>
      typeof value === "string" && value.trim() ? [[key, value.trim()]] : [],
    ),
  );
  const store: SallaStoreProfile = {
    name: info.data.name ?? null,
    description:
      plainText(info.data.description, MAX_DESCRIPTION_CHARS) || null,
    domain: info.data.domain ?? null,
    email: info.data.email ?? null,
    social,
  };

  const maxProducts = deps.maxProducts ?? SALLA_MAX_PRODUCTS;
  const perPage = deps.perPage ?? DEFAULT_PER_PAGE;
  const products: SallaCatalogProduct[] = [];
  let truncated = false;
  // Each page asks for the next page number; the page cap ends the loop
  // even if Salla always answers that there is more.
  const maxPages = Math.ceil(maxProducts / perPage) + 1;
  for (let page = 1; page <= maxPages; page += 1) {
    if (deps.signal?.aborted) throw new Error("Salla catalog read aborted");
    const body = parseJson(
      await getSalla(
        accessToken,
        `/products?page=${page}&per_page=${perPage}`,
        deps,
      ),
      productsPageSchema,
    );
    if (!body) throw new Error(SALLA_CATALOG_FAILURE.unreadable);
    for (const raw of body.data) {
      const product = toProduct(raw);
      if (!product) continue;
      if (products.length >= maxProducts) {
        truncated = true;
        break;
      }
      products.push(product);
    }
    const pagination = body.pagination;
    const hasNext = pagination
      ? Boolean(pagination.next ?? pagination.links?.next) ||
        (pagination.currentPage ?? page) < (pagination.totalPages ?? 0)
      : body.data.length >= perPage;
    if (truncated || body.data.length === 0 || !hasNext) break;
    // More pages remain: the product cap or the page cap ends the read.
    if (products.length >= maxProducts || page === maxPages) {
      truncated = true;
      break;
    }
  }
  return { store, products, truncated };
}

function formatMoney(amount: number, currency: string | null): string {
  return currency ? `${amount} ${currency}` : String(amount);
}

const SOCIAL_LABELS: Record<string, string> = {
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  twitter: "X (Twitter)",
  instagram: "Instagram",
  snapchat: "Snapchat",
  tiktok: "TikTok",
  facebook: "Facebook",
  youtube: "YouTube",
  maroof: "Maroof",
};

function renderStore(store: SallaStoreProfile): string {
  const lines = [`# ${store.name ?? "Store"}`];
  if (store.domain) lines.push(`Source: ${store.domain}`);
  lines.push("");
  if (store.description) lines.push(store.description, "");
  if (store.domain) lines.push(`Website: ${store.domain}`);
  if (store.email) lines.push(`Email: ${store.email}`);
  for (const [key, value] of Object.entries(store.social)) {
    lines.push(`${SOCIAL_LABELS[key] ?? key}: ${value}`);
  }
  return lines.join("\n").trim();
}

function renderProduct(product: SallaCatalogProduct): string {
  const lines = [`# ${product.name}`];
  if (product.url) lines.push(`Source: ${product.url}`);
  lines.push("");
  if (product.price !== null) {
    lines.push(
      product.salePrice !== null
        ? `Price: ${formatMoney(product.salePrice, product.currency)} (was ${formatMoney(product.price, product.currency)})`
        : `Price: ${formatMoney(product.price, product.currency)}`,
    );
  }
  lines.push(
    `Availability: ${product.isAvailable ? "in stock" : "out of stock"}`,
  );
  if (product.sku) lines.push(`SKU: ${product.sku}`);
  if (product.brand) lines.push(`Brand: ${product.brand}`);
  if (product.categories.length > 0) {
    lines.push(`Categories: ${product.categories.join(", ")}`);
  }
  if (product.description) lines.push("", product.description);
  return lines.join("\n").trim();
}

/** The catalog as one markdown document, one section per page. */
export function renderSallaCatalog(catalog: SallaCatalog): string {
  return [renderStore(catalog.store), ...catalog.products.map(renderProduct)]
    .join("\n\n---\n\n")
    .concat("\n");
}

const isDisconnectedError = (error: unknown) =>
  error instanceof Error &&
  error.message === SALLA_CATALOG_FAILURE.disconnected;

/** Vault rows that say the store must be connected again. */
const DISCONNECTED_TOKEN_CODES = new Set([
  "salla.not_connected",
  "salla.token_rejected",
]);

/**
 * A token for the read. Missing tokens, or a refresh Salla refused
 * (`invalid_grant`), mean the store is gone; a refresh that failed for
 * another reason (network, Salla down) is retried like an unreadable store.
 */
async function sallaToken(get: () => Promise<string>): Promise<string> {
  try {
    return await get();
  } catch (error) {
    const isDisconnected =
      error instanceof HttpException &&
      DISCONNECTED_TOKEN_CODES.has(error.code ?? "");
    throw new Error(
      isDisconnected
        ? SALLA_CATALOG_FAILURE.disconnected
        : SALLA_CATALOG_FAILURE.unreadable,
      { cause: error },
    );
  }
}

/**
 * Reads a workspace's store for its synced knowledge source: the document
 * to index and the metadata the dashboard shows.
 */
export async function readSallaCatalogSource(
  workspaceId: string,
  deps: SallaCatalogDeps = {},
): Promise<{ buffer: Buffer; metadata: Record<string, unknown> }> {
  const accessToken = await sallaToken(() => getSallaAccessToken(workspaceId));
  let catalog: SallaCatalog;
  try {
    catalog = await fetchSallaCatalog(accessToken, deps);
  } catch (error) {
    if (!isDisconnectedError(error)) throw error;
    // Rejected before its expiry (revoked, or rotated elsewhere): refresh
    // and read once more; a second rejection means the store is gone.
    const refreshed = await sallaToken(() =>
      refreshSallaAccessToken(workspaceId, accessToken),
    );
    catalog = await fetchSallaCatalog(refreshed, deps);
  }
  const buffer = Buffer.from(renderSallaCatalog(catalog), "utf8");
  return {
    buffer,
    metadata: {
      contentType: "text/markdown",
      sizeBytes: buffer.byteLength,
      // The store profile is one page, each product another.
      pagesCount: catalog.products.length + 1,
      productsCount: catalog.products.length,
      truncated: catalog.truncated,
      origin: catalog.store.domain,
      siteTitle: catalog.store.name?.slice(0, 200) ?? null,
    },
  };
}
