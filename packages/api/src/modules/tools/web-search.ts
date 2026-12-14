import { isIP } from "node:net";
import { domainToASCII } from "node:url";
import * as z from "zod";

import { BRAND, HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { env } from "../../env";
import { safeHttpRequest } from "../core/safe-http";
import { extractTitleAndTextFromHtml } from "../knowledge/crawler";

import type {
  IWebSearchProvider,
  WebPageContent,
  WebPageRequest,
  WebSearchHit,
  WebSearchQuery,
} from "../core/contracts";
import type { SafeHttpDeps } from "../core/safe-http";

/** Most domains an agent's web search allow-list may hold. */
export const WEB_SEARCH_MAX_DOMAINS = 20;

const REQUEST_TIMEOUT_MS = 8000;
const MAX_SEARCH_BYTES = 512 * 1024;
const MAX_PAGE_BYTES = 1024 * 1024;
/** More `site:` operators than this make a poor query; results are filtered anyway. */
const MAX_SITE_OPERATORS = 5;
const USER_AGENT = `${BRAND.name}Bot/1.0 (+${BRAND.url})`;

/** ASCII host names with a dot and an alphabetic (or punycode) TLD. */
const DOMAIN_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

function isBlockedHostName(host: string): boolean {
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  );
}

/**
 * An allow-list entry as stored: the lower-case ASCII (punycode) host, with
 * no scheme, port, path or wildcard (subdomains are always included). Null
 * when it is not a public domain name (IPs and local names included).
 */
export function normalizeWebSearchDomain(raw: string): string | null {
  let value = raw.trim().toLowerCase();
  if (value.startsWith("*.")) value = value.slice(2);
  value = value.replace(/\.+$/, "");
  if (!value || /[^\p{L}\p{M}\p{N}.-]/u.test(value)) return null;
  const ascii = domainToASCII(value);
  if (!ascii || !DOMAIN_PATTERN.test(ascii) || isBlockedHostName(ascii)) {
    return null;
  }
  return ascii;
}

export type NormalizedDomains =
  | { ok: true; domains: string[] }
  | { ok: false; invalid: string };

/** Normalizes and dedupes an allow-list; reports the first bad entry. */
export function normalizeWebSearchDomains(
  raw: readonly string[],
): NormalizedDomains {
  const domains: string[] = [];
  for (const entry of raw) {
    const domain = normalizeWebSearchDomain(entry);
    if (!domain) return { ok: false, invalid: entry };
    if (!domains.includes(domain)) domains.push(domain);
  }
  return { ok: true, domains };
}

/** The host is an allowed domain or one of its subdomains; empty allows all. */
export function isWebHostAllowed(
  host: string,
  domains: readonly string[],
): boolean {
  if (domains.length === 0) return true;
  const clean = host.toLowerCase().replace(/\.+$/, "");
  return domains.some(
    (domain) => clean === domain || clean.endsWith(`.${domain}`),
  );
}

/**
 * A URL the agent may read: http(s) on a default port, a public-looking
 * domain name (never an IP, localhost or a single-label name), no embedded
 * credentials, inside the allow-list. Null otherwise. The address it
 * resolves to is checked when the page is read.
 */
export function parseAllowedWebUrl(
  raw: string,
  domains: readonly string[],
): URL | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.port) return null;
  const host = url.hostname.replace(/\.+$/, "");
  if (!host || host.startsWith("[") || isIP(host) !== 0) return null;
  if (!DOMAIN_PATTERN.test(host) || isBlockedHostName(host)) return null;
  if (!isWebHostAllowed(host, domains)) return null;
  url.hash = "";
  return url;
}

/** `safeHttpRequest` host patterns for an allow-list (undefined: any host). */
function allowedHostPatterns(domains: readonly string[]): string[] | undefined {
  return domains.length > 0
    ? domains.map((domain) => `*.${domain}`)
    : undefined;
}

function withTimeout(signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function upstreamError(code: string, message: string): HttpException {
  return new HttpException(HttpStatusCode.BAD_GATEWAY, { code, message });
}

function tooLarge(): HttpException {
  return new HttpException(HttpStatusCode.PAYLOAD_TOO_LARGE, {
    code: "http.response_too_large",
    message: "Remote response exceeds size limit",
  });
}

/** A base URL that ends in "/", so relative paths resolve under it. */
function withTrailingSlash(raw: string): string {
  return raw.endsWith("/") ? raw : `${raw}/`;
}

async function readBoundedText(res: Response, maxBytes: number) {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge();
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** A relevance hint for the backend; the allow-list is enforced on results. */
function scopeQuery(query: string, domains: readonly string[]): string {
  if (domains.length === 0 || domains.length > MAX_SITE_OPERATORS) {
    return query;
  }
  const sites = domains.map((domain) => `site:${domain}`);
  return sites.length === 1
    ? `${query} ${sites[0]}`
    : `${query} (${sites.join(" OR ")})`;
}

const searxngResultSchema = z.object({
  url: z.string(),
  title: z.string().optional(),
  content: z.string().optional(),
});

const searxngResponseSchema = z.object({
  results: z.array(z.unknown()).default([]),
});

const crawl4aiResponseSchema = z.object({
  markdown: z.string(),
  success: z.boolean().optional(),
});

type FetchImpl = (input: URL, init?: RequestInit) => Promise<Response>;

export interface SearxngProviderConfig {
  /** SearXNG base URL (operator-run; its JSON format must be enabled). */
  searchUrl: string;
  /**
   * Crawl4AI base URL: it turns the fetched HTML into markdown (it never
   * fetches a page). Without it the HTML is converted here.
   */
  readerUrl?: string;
  fetchImpl?: FetchImpl;
  safeHttpDeps?: SafeHttpDeps;
}

/**
 * SearXNG for search. Pages are always fetched with `safeHttpRequest` (DNS
 * pinned, private addresses refused, each redirect re-checked against the
 * allow-list); Crawl4AI, when configured, only converts the HTML.
 */
export function createSearxngProvider(
  config: SearxngProviderConfig,
): IWebSearchProvider {
  const fetchImpl: FetchImpl =
    config.fetchImpl ?? ((url, init) => fetch(url, init));

  async function search(input: WebSearchQuery): Promise<WebSearchHit[]> {
    const url = new URL("search", withTrailingSlash(config.searchUrl));
    url.searchParams.set("q", scopeQuery(input.query, input.domains));
    url.searchParams.set("format", "json");
    url.searchParams.set("safesearch", "1");
    const res = await fetchImpl(url, {
      headers: { accept: "application/json" },
      signal: withTimeout(input.signal),
    });
    if (!res.ok) {
      throw upstreamError(
        "web.search_failed",
        `Search backend answered ${res.status}`,
      );
    }
    const body = searxngResponseSchema.parse(
      JSON.parse(await readBoundedText(res, MAX_SEARCH_BYTES)),
    );
    const hits: WebSearchHit[] = [];
    for (const raw of body.results) {
      const parsed = searxngResultSchema.safeParse(raw);
      if (!parsed.success) continue;
      const allowed = parseAllowedWebUrl(parsed.data.url, input.domains);
      if (!allowed) continue;
      hits.push({
        url: allowed.href,
        title: parsed.data.title?.trim() ?? "",
        snippet: parsed.data.content?.trim() ?? "",
      });
      if (hits.length >= input.limit) break;
    }
    return hits;
  }

  /**
   * The page itself, always through `safeHttpRequest`: DNS pinned, private
   * addresses refused, each redirect re-checked against the allow-list.
   */
  async function fetchPage(
    input: WebPageRequest,
  ): Promise<{ kind: "html" | "text"; body: string }> {
    const res = await safeHttpRequest(
      {
        url: input.url,
        method: "GET",
        headers: {
          accept: "text/html,text/plain;q=0.9",
          "user-agent": USER_AGENT,
        },
        timeoutMs: REQUEST_TIMEOUT_MS,
        maxBytes: MAX_PAGE_BYTES,
        allowedHosts: allowedHostPatterns(input.domains),
      },
      config.safeHttpDeps,
    );
    if (res.status < 200 || res.status >= 300) {
      throw upstreamError(
        "web.page_unavailable",
        `Page answered ${res.status}`,
      );
    }
    const rawType = res.headers["content-type"];
    const contentType = (Array.isArray(rawType) ? rawType[0] : rawType) ?? "";
    const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
    const body = res.bodyBuffer.toString("utf8");
    if (mime === "text/html" || mime === "application/xhtml+xml") {
      return { kind: "html", body };
    }
    if (mime === "text/plain" || mime === "text/markdown") {
      return { kind: "text", body };
    }
    throw new HttpException(HttpStatusCode.UNSUPPORTED_MEDIA_TYPE, {
      code: "web.unsupported_content",
      message: "Only HTML and text pages can be read",
    });
  }

  /**
   * Crawl4AI only converts HTML already fetched (`raw:`): given a URL it
   * would follow redirects (off the allow-list, to private addresses) and
   * resolve DNS again, with none of the checks above (PR #546 review).
   */
  async function toMarkdownWithCrawl4ai(
    readerUrl: string,
    html: string,
    signal: AbortSignal | undefined,
  ): Promise<{ title: string; text: string }> {
    const res = await fetchImpl(new URL("md", withTrailingSlash(readerUrl)), {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({ url: `raw:${html}`, f: "fit" }),
      signal: withTimeout(signal),
    });
    if (!res.ok) {
      throw upstreamError(
        "web.page_unavailable",
        `Page reader answered ${res.status}`,
      );
    }
    const body = crawl4aiResponseSchema.parse(
      JSON.parse(await readBoundedText(res, MAX_PAGE_BYTES)),
    );
    if (body.success === false) {
      throw upstreamError("web.page_unavailable", "Page reader failed");
    }
    const heading = /^#{1,3}\s+(.+)$/m.exec(body.markdown)?.[1]?.trim();
    return { title: heading ?? "", text: body.markdown.trim() };
  }

  async function readPage(input: WebPageRequest): Promise<WebPageContent> {
    const page = await fetchPage(input);
    if (page.kind === "text") {
      return { url: input.url, title: "", text: page.body.trim() };
    }
    if (config.readerUrl) {
      const converted = await toMarkdownWithCrawl4ai(
        config.readerUrl,
        page.body,
        input.signal,
      );
      return { url: input.url, ...converted };
    }
    const { title, textContent } = extractTitleAndTextFromHtml(page.body);
    return { url: input.url, title, text: textContent };
  }

  return {
    searchBackend: "searxng",
    readerBackend: config.readerUrl ? "crawl4ai" : "direct",
    search,
    readPage,
  };
}

/**
 * The server's web search backend: SearXNG when `WEB_SEARCH_SEARXNG_URL`
 * is set, else none (the feature is off for every agent).
 */
export function createDefaultWebSearchProvider(): IWebSearchProvider | null {
  const searchUrl = env.WEB_SEARCH_SEARXNG_URL;
  if (!searchUrl) return null;
  return createSearxngProvider({
    searchUrl,
    readerUrl: env.WEB_SEARCH_CRAWL4AI_URL,
  });
}

/** What one web lookup costs (self-hosted backends: 0 unless set). */
export function webLookupCostUsd(): number {
  return env.WEB_SEARCH_LOOKUP_COST_USD ?? 0;
}
