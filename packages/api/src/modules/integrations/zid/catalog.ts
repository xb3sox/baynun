import * as z from "zod";

import { HttpException } from "@workspace/shared/utils";

import { htmlToText } from "../../channels/email/parse";
import { parseJson } from "../salla/service";
import { getZidCredentials, refreshZidCredentials } from "./connection";
import { fetchZidStoreProfile, getZid } from "./service";

import type { SafeHttpDeps } from "../../core/safe-http";
import type { ZidCredentials, ZidStoreProfile } from "./service";

/**
 * The store's catalog as a knowledge source (issue #100): the store
 * profile and every published product (`GET /products/`), as one markdown
 * document the worker indexes like a website reading. Drafts are left out,
 * so the agent never mentions what the store does not sell. Names and
 * descriptions are kept in Arabic and English when the store has both.
 */

/** Stable failure messages; failure-reason.ts passes them on to the UI. */
export const ZID_CATALOG_FAILURE = {
  disconnected: "Zid store is not connected",
  // 403: the app lacks `products.read`, or a new scope awaits approval.
  forbidden: "Zid store did not allow reading its products",
  unreadable: "Zid store could not be read",
} as const;

/** Products a single sync reads at most (the storage quota still applies). */
export const ZID_MAX_PRODUCTS = 2000;
const DEFAULT_PAGE_SIZE = 50;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_PAGE_BYTES = 4 * 1024 * 1024;
const MAX_DESCRIPTION_CHARS = 4000;

export interface ZidCatalogProduct {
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
}

export interface ZidCatalog {
  store: ZidStoreProfile;
  products: ZidCatalogProduct[];
  /** More products were listed than one sync reads. */
  truncated: boolean;
}

export interface ZidCatalogDeps {
  safeHttpDeps?: SafeHttpDeps;
  signal?: AbortSignal;
  maxProducts?: number;
  pageSize?: number;
}

const optionalText = z.string().nullable().optional().catch(null);
/** Zid sends names and descriptions as `{ ar, en }`, sometimes as text. */
const localizedSchema = z
  .union([z.string(), z.object({ ar: optionalText, en: optionalText }).loose()])
  .nullable()
  .optional()
  .catch(null);
const numberSchema = z.coerce.number().nullable().optional().catch(null);

const productSchema = z
  .object({
    id: z.union([z.number(), z.string().min(1)]).transform(String),
    name: localizedSchema,
    sku: optionalText,
    is_draft: z.boolean().nullable().optional().catch(null),
    is_published: z.boolean().nullable().optional().catch(null),
    html_url: optionalText,
    description: localizedSchema,
    short_description: localizedSchema,
    price: numberSchema,
    sale_price: numberSchema,
    currency: optionalText,
    quantity: numberSchema,
    is_infinite: z.boolean().nullable().optional().catch(null),
    categories: z
      .array(z.object({ name: localizedSchema }).loose())
      .nullable()
      .optional()
      .catch(null),
  })
  .loose();

const productsPageSchema = z
  .object({
    results: z.array(z.unknown()),
    next: z.string().nullable().optional().catch(null),
    count: z.number().nullable().optional().catch(null),
  })
  .loose();

function plainText(raw: string | null | undefined, max: number): string {
  if (!raw) return "";
  return htmlToText(raw).slice(0, max).trim();
}

/** Arabic and English of a localized field, once each, as plain text. */
function localized(
  value: z.infer<typeof localizedSchema>,
  max: number,
  separator: string,
): string {
  if (!value) return "";
  if (typeof value === "string") return plainText(value, max);
  const parts = [plainText(value.ar, max), plainText(value.en, max)].filter(
    Boolean,
  );
  return [...new Set(parts)].join(separator);
}

function toProduct(raw: unknown): ZidCatalogProduct | null {
  const parsed = productSchema.safeParse(raw);
  if (!parsed.success) return null;
  const product = parsed.data;
  if (product.is_draft === true || product.is_published === false) return null;
  const name = localized(product.name, 300, " / ");
  if (!name) return null;
  const price = product.price ?? null;
  const sale = product.sale_price ?? null;
  const description =
    localized(product.description, MAX_DESCRIPTION_CHARS, "\n\n") ||
    localized(product.short_description, MAX_DESCRIPTION_CHARS, "\n\n");
  return {
    id: product.id,
    name,
    url: product.html_url || null,
    description,
    price,
    salePrice:
      sale !== null && sale > 0 && (price === null || sale < price)
        ? sale
        : null,
    currency: product.currency || null,
    isAvailable:
      product.is_infinite === true ||
      product.quantity === null ||
      product.quantity === undefined ||
      product.quantity > 0,
    sku: product.sku || null,
    categories: (product.categories ?? [])
      .map((category) => localized(category.name, 100, " / "))
      .filter(Boolean),
  };
}

async function getProductsPage(
  credentials: ZidCredentials,
  page: number,
  pageSize: number,
  deps: ZidCatalogDeps,
): Promise<z.infer<typeof productsPageSchema>> {
  let response: Awaited<ReturnType<typeof getZid>>;
  try {
    response = await getZid(
      credentials,
      `/products/?page=${page}&page_size=${pageSize}`,
      {
        // The product endpoints name the store and the caller's role.
        headers: { "store-id": credentials.storeId, role: "Manager" },
        timeoutMs: REQUEST_TIMEOUT_MS,
        maxBytes: MAX_PAGE_BYTES,
        safeHttpDeps: deps.safeHttpDeps,
      },
    );
  } catch (error) {
    throw new Error(ZID_CATALOG_FAILURE.unreadable, { cause: error });
  }
  if (response.status === 401) {
    throw new Error(ZID_CATALOG_FAILURE.disconnected);
  }
  if (response.status === 403) {
    throw new Error(ZID_CATALOG_FAILURE.forbidden);
  }
  const body = parseJson(response.bodyBuffer, productsPageSchema);
  if (response.status !== 200 || !body) {
    throw new Error(ZID_CATALOG_FAILURE.unreadable);
  }
  return body;
}

async function readProfile(
  credentials: ZidCredentials,
  deps: ZidCatalogDeps,
): Promise<ZidStoreProfile> {
  try {
    return await fetchZidStoreProfile(credentials, deps);
  } catch (error) {
    const isRejected =
      error instanceof HttpException && error.code === "zid.unauthorized";
    throw new Error(
      isRejected
        ? ZID_CATALOG_FAILURE.disconnected
        : ZID_CATALOG_FAILURE.unreadable,
      { cause: error },
    );
  }
}

/** Reads the store profile and its published products from the Zid API. */
export async function fetchZidCatalog(
  credentials: ZidCredentials,
  deps: ZidCatalogDeps = {},
): Promise<ZidCatalog> {
  const store = await readProfile(credentials, deps);
  const maxProducts = deps.maxProducts ?? ZID_MAX_PRODUCTS;
  const pageSize = deps.pageSize ?? DEFAULT_PAGE_SIZE;
  const products: ZidCatalogProduct[] = [];
  let truncated = false;
  // Pages are counted here: Zid's `next` link is followed only as a
  // signal (it is plain http), and the page cap ends the loop even if Zid
  // always answers that there is more.
  const maxPages = Math.ceil(maxProducts / pageSize) + 1;
  for (let page = 1; page <= maxPages; page += 1) {
    if (deps.signal?.aborted) throw new Error("Zid catalog read aborted");
    const body = await getProductsPage(credentials, page, pageSize, deps);
    for (const raw of body.results) {
      const product = toProduct(raw);
      if (!product) continue;
      if (products.length >= maxProducts) {
        truncated = true;
        break;
      }
      products.push(product);
    }
    const hasNext = Boolean(body.next);
    if (truncated || body.results.length === 0 || !hasNext) break;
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

function renderStore(store: ZidStoreProfile): string {
  const lines = [`# ${store.name ?? "Store"}`];
  if (store.url) lines.push(`Source: ${store.url}`);
  lines.push("");
  if (store.url) lines.push(`Website: ${store.url}`);
  if (store.email) lines.push(`Email: ${store.email}`);
  return lines.join("\n").trim();
}

function renderProduct(product: ZidCatalogProduct): string {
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
  if (product.categories.length > 0) {
    lines.push(`Categories: ${product.categories.join(", ")}`);
  }
  if (product.description) lines.push("", product.description);
  return lines.join("\n").trim();
}

/** The catalog as one markdown document, one section per page. */
export function renderZidCatalog(catalog: ZidCatalog): string {
  return [renderStore(catalog.store), ...catalog.products.map(renderProduct)]
    .join("\n\n---\n\n")
    .concat("\n");
}

const isDisconnectedError = (error: unknown) =>
  error instanceof Error && error.message === ZID_CATALOG_FAILURE.disconnected;

/** Vault rows that say the store must be connected again. */
const DISCONNECTED_TOKEN_CODES = new Set([
  "zid.not_connected",
  "zid.token_rejected",
]);

/**
 * Credentials for the read. Missing tokens, or a refresh Zid refused, mean
 * the store is gone; a refresh that failed for another reason (network,
 * Zid down) is retried like an unreadable store.
 */
async function zidCredentials(
  get: () => Promise<ZidCredentials>,
): Promise<ZidCredentials> {
  try {
    return await get();
  } catch (error) {
    const isDisconnected =
      error instanceof HttpException &&
      DISCONNECTED_TOKEN_CODES.has(error.code ?? "");
    throw new Error(
      isDisconnected
        ? ZID_CATALOG_FAILURE.disconnected
        : ZID_CATALOG_FAILURE.unreadable,
      { cause: error },
    );
  }
}

/**
 * Reads a workspace's store for its synced knowledge source: the document
 * to index and the metadata the dashboard shows.
 */
export async function readZidCatalogSource(
  workspaceId: string,
  deps: ZidCatalogDeps = {},
): Promise<{ buffer: Buffer; metadata: Record<string, unknown> }> {
  const credentials = await zidCredentials(() =>
    getZidCredentials(workspaceId),
  );
  let catalog: ZidCatalog;
  try {
    catalog = await fetchZidCatalog(credentials, deps);
  } catch (error) {
    if (!isDisconnectedError(error)) throw error;
    // Rejected before its expiry (rotated elsewhere): refresh and read
    // once more; a second rejection means the store is gone.
    const refreshed = await zidCredentials(() =>
      refreshZidCredentials(workspaceId, credentials),
    );
    catalog = await fetchZidCatalog(refreshed, deps);
  }
  const buffer = Buffer.from(renderZidCatalog(catalog), "utf8");
  return {
    buffer,
    metadata: {
      contentType: "text/markdown",
      sizeBytes: buffer.byteLength,
      // The store profile is one page, each product another.
      pagesCount: catalog.products.length + 1,
      productsCount: catalog.products.length,
      truncated: catalog.truncated,
      origin: catalog.store.url,
      siteTitle: catalog.store.name?.slice(0, 200) ?? null,
    },
  };
}
