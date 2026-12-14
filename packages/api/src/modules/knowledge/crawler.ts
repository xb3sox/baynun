import { BRAND, HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import {
  isHostNotFoundError,
  resolveAndValidatePublicUrl,
  safeHttpRequest,
} from "../core/safe-http";

import type { SafeHttpDeps } from "../core/safe-http";

const DEFAULT_MAX_DEPTH = 2;
const MAX_ALLOWED_DEPTH = 2;
const DEFAULT_MAX_PAGES = 50;
const MAX_ALLOWED_PAGES = 50;
const CRAWL_TIMEOUT_MS = 10_000;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const BOT_NAME = `${BRAND.name}Bot`;
const USER_AGENT = `${BOT_NAME}/1.0 (+${BRAND.url})`;
/** robots.txt sections this crawler obeys: its name, and the pre-#658 one. */
const ROBOTS_AGENTS = new Set([BOT_NAME.toLowerCase(), "wasilbot"]);

export interface CrawledPage {
  url: string;
  depth: number;
  title: string;
  textContent: string;
  contentType: string;
}

export interface CrawlWebsiteResult {
  seedUrl: string;
  origin: string;
  pages: CrawledPage[];
  skippedCount: number;
}

export interface RobotsRules {
  disallow: string[];
  allow: string[];
}

/** Source metadata `focus` of a demo bot's website reading (#580). */
export const STORE_POLICIES_FOCUS = "store_policies";

// FAQ, shipping, delivery, returns and policy pages, in English and Arabic.
const STORE_POLICY_PATH =
  /faq|question|help|support|shipping|delivery|return|refund|exchange|polic|terms|warranty|about|contact|سؤال|أسئلة|اسئلة|الأسئلة|مساعدة|شحن|الشحن|توصيل|التوصيل|استرجاع|الاسترجاع|استبدال|الاستبدال|سياسة|الشروط|ضمان|من-نحن|تواصل/;

/**
 * A store page a demo bot (issue #580) answers from: its URL path names a
 * FAQ, shipping, returns or policy page.
 */
export function isStorePolicyUrl(rawUrl: string): boolean {
  let path: string;
  try {
    const parsed = new URL(rawUrl);
    path = decodeURIComponent(parsed.pathname + parsed.search);
  } catch {
    return false;
  }
  return STORE_POLICY_PATH.test(path.toLowerCase());
}

export function canonicalizeUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  parsed.hash = "";
  if (parsed.pathname.length > 1 && parsed.pathname.endsWith("/")) {
    parsed.pathname = parsed.pathname.slice(0, -1);
  }
  return parsed.toString();
}

export function parseRobotsTxtRules(robotsText: string): RobotsRules {
  const cleanText = robotsText.replace(/^\uFEFF/, "");
  const wildcardRules: RobotsRules = { disallow: [], allow: [] };
  const botRules: RobotsRules = { disallow: [], allow: [] };

  let activeTarget: "none" | "wildcard" | "bot" = "none";
  let seenRuleInGroup = false;

  for (const rawLine of cleanText.split(/\r?\n/)) {
    const trimmedRaw = rawLine.trim();
    if (trimmedRaw.length === 0) {
      activeTarget = "none";
      seenRuleInGroup = false;
      continue;
    }

    // Pure comment lines must NOT end an active User-agent section
    if (trimmedRaw.startsWith("#")) {
      continue;
    }

    const cleanLine = (trimmedRaw.split("#")[0] ?? "").trim();
    const colonIdx = cleanLine.indexOf(":");
    if (colonIdx === -1) continue;

    const field = cleanLine.slice(0, colonIdx).trim().toLowerCase();
    const value = cleanLine.slice(colonIdx + 1).trim();

    if (field === "user-agent") {
      if (seenRuleInGroup) {
        activeTarget = "none";
        seenRuleInGroup = false;
      }
      const agentLower = value.toLowerCase();
      if (ROBOTS_AGENTS.has(agentLower)) {
        activeTarget = "bot";
      } else if (agentLower === "*" && activeTarget !== "bot") {
        activeTarget = "wildcard";
      }
      continue;
    }

    if (activeTarget === "none") continue;
    seenRuleInGroup = true;

    if (!value) continue;
    const bucket = activeTarget === "bot" ? botRules : wildcardRules;
    if (field === "disallow") {
      bucket.disallow.push(value);
    } else if (field === "allow") {
      bucket.allow.push(value);
    }
  }

  return botRules.disallow.length > 0 || botRules.allow.length > 0
    ? botRules
    : wildcardRules;
}

function matchesRobotsPrefix(path: string, pattern: string): boolean {
  if (pattern === "/") return true;
  if (!pattern.includes("*") && !pattern.endsWith("$")) {
    return path.startsWith(pattern);
  }
  const hasEndAnchor = pattern.endsWith("$");
  const core = hasEndAnchor ? pattern.slice(0, -1) : pattern;
  const escaped = core
    .split("*")
    .map((part) => part.replaceAll(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  const regex = new RegExp(`^${escaped}${hasEndAnchor ? "$" : ""}`);
  return regex.test(path);
}

export function isRobotsDisallowed(
  pathnameAndSearch: string,
  rules: RobotsRules,
): boolean {
  let longestAllow = -1;
  let longestDisallow = -1;

  for (const allowPattern of rules.allow) {
    if (
      matchesRobotsPrefix(pathnameAndSearch, allowPattern) &&
      allowPattern.length > longestAllow
    ) {
      longestAllow = allowPattern.length;
    }
  }

  for (const disallowPattern of rules.disallow) {
    if (
      matchesRobotsPrefix(pathnameAndSearch, disallowPattern) &&
      disallowPattern.length > longestDisallow
    ) {
      longestDisallow = disallowPattern.length;
    }
  }

  if (longestDisallow === -1) return false;
  return longestDisallow > longestAllow;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replaceAll("&nbsp;", " ")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&apos;", "'")
    .replaceAll(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0
        ? String.fromCodePoint(code)
        : "";
    })
    .replaceAll(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0
        ? String.fromCodePoint(code)
        : "";
    });
}

export function extractTitleAndTextFromHtml(html: string): {
  title: string;
  textContent: string;
} {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = decodeHtmlEntities(titleMatch?.[1] ?? "")
    .replaceAll(/\s+/g, " ")
    .trim();

  const stripped = html
    .replaceAll(/<!--[\s\S]*?-->/g, " ")
    .replaceAll(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replaceAll(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replaceAll(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
    .replaceAll(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, " ")
    .replaceAll(/<\/?(?:p|div|li|br|h[1-6]|tr|section|article)\b[^>]*>/gi, "\n")
    .replaceAll(/<[^>]+>/g, " ");

  const decoded = decodeHtmlEntities(stripped);
  const textContent = decoded
    .replaceAll(/[ \t\f\v]+/g, " ")
    .replaceAll(/\n[ ]+/g, "\n")
    .replaceAll(/\n{3,}/g, "\n\n")
    .trim();

  return { title, textContent };
}

function extractSameOriginLinks(
  html: string,
  baseUrl: string,
  seedOrigin: string,
): string[] {
  const links: string[] = [];
  const hrefRegex = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let match: RegExpExecArray | null;

  while ((match = hrefRegex.exec(html)) !== null) {
    const rawHref = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (
      !rawHref ||
      rawHref.startsWith("#") ||
      /^(?:mailto:|tel:|javascript:|data:)/i.test(rawHref)
    ) {
      continue;
    }
    try {
      const resolved = new URL(rawHref, baseUrl);
      if (resolved.origin !== seedOrigin) continue;
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
        continue;
      }
      links.push(canonicalizeUrl(resolved.toString()));
    } catch {
      continue;
    }
  }

  return links;
}

function getHeaderContentType(
  headers: Record<string, string | string[] | undefined>,
): string {
  const raw = headers["content-type"];
  const val = Array.isArray(raw) ? (raw[0] ?? "") : (raw ?? "");
  return val.split(";")[0]?.trim().toLowerCase() ?? "";
}

async function fetchRobotsRules(
  seedOrigin: string,
  deps: SafeHttpDeps,
): Promise<RobotsRules> {
  try {
    const res = await safeHttpRequest(
      {
        url: `${seedOrigin}/robots.txt`,
        method: "GET",
        headers: { "user-agent": USER_AGENT },
        sameOriginOnly: true,
        timeoutMs: 5_000,
        maxBytes: 256_000,
      },
      deps,
    );
    if (res.status >= 200 && res.status < 300) {
      return parseRobotsTxtRules(res.bodyBuffer.toString("utf8"));
    }
    return { disallow: [], allow: [] };
  } catch {
    return { disallow: [], allow: [] };
  }
}

/**
 * Validates a seed URL (public host, allowed scheme) and returns it in the
 * canonical form the crawl stores, without fetching anything.
 */
/**
 * The public-address check for a website to read. A name that does not exist
 * is the person's typo: the typed "could not be resolved" refusal (4xx), not
 * a server error. A resolver outage still fails as one.
 */
async function validateSeed(
  seedUrl: string,
  deps: Pick<SafeHttpDeps, "resolveDns">,
) {
  try {
    return await resolveAndValidatePublicUrl(
      seedUrl,
      {},
      { resolveDns: deps.resolveDns },
    );
  } catch (error) {
    if (isHostNotFoundError(error)) {
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "ssrf.dns_resolution_failed",
        message: "Hostname could not be resolved",
      });
    }
    throw error;
  }
}

export async function resolveCrawlSeed(
  seedUrl: string,
  deps: Pick<SafeHttpDeps, "resolveDns"> = {},
): Promise<{ seedUrl: string; origin: string }> {
  const validated = await validateSeed(seedUrl, deps);
  return {
    seedUrl: canonicalizeUrl(validated.url.toString()),
    origin: validated.url.origin,
  };
}

export async function crawlWebsite(
  input: {
    seedUrl: string;
    maxDepth?: number;
    maxPages?: number;
    /** Aborted when the attempt is abandoned: no further pages are fetched. */
    signal?: AbortSignal;
    /** Queued pages it matches are read first (a demo's policy pages, #580). */
    prioritize?: (url: string) => boolean;
  },
  deps: SafeHttpDeps = {},
): Promise<CrawlWebsiteResult> {
  const validatedSeed = await validateSeed(input.seedUrl, deps);
  const seedOrigin = validatedSeed.url.origin;
  const maxDepth = Math.min(
    MAX_ALLOWED_DEPTH,
    Math.max(0, Math.floor(input.maxDepth ?? DEFAULT_MAX_DEPTH)),
  );
  const maxPages = Math.min(
    MAX_ALLOWED_PAGES,
    Math.max(1, Math.floor(input.maxPages ?? DEFAULT_MAX_PAGES)),
  );

  const robotsRules = await fetchRobotsRules(seedOrigin, deps);
  const startUrl = canonicalizeUrl(validatedSeed.url.toString());

  const visited = new Set<string>([startUrl]);
  const queue: Array<{ url: string; depth: number }> = [
    { url: startUrl, depth: 0 },
  ];
  const pages: CrawledPage[] = [];
  let skippedCount = 0;

  while (queue.length > 0 && pages.length < maxPages) {
    input.signal?.throwIfAborted();
    const preferred = input.prioritize
      ? queue.findIndex((entry) => input.prioritize?.(entry.url))
      : -1;
    const next = preferred > 0 ? queue.splice(preferred, 1)[0] : queue.shift();
    if (!next) break;

    const parsedNext = new URL(next.url);
    if (
      parsedNext.origin !== seedOrigin ||
      isRobotsDisallowed(
        `${parsedNext.pathname}${parsedNext.search}`,
        robotsRules,
      )
    ) {
      skippedCount += 1;
      continue;
    }

    let response: Awaited<ReturnType<typeof safeHttpRequest>>;
    try {
      response = await safeHttpRequest(
        {
          url: next.url,
          method: "GET",
          headers: {
            "user-agent": USER_AGENT,
            accept: "text/html,application/xhtml+xml,text/plain",
          },
          sameOriginOnly: true,
          timeoutMs: CRAWL_TIMEOUT_MS,
          maxBytes: MAX_PAGE_BYTES,
        },
        deps,
      );
    } catch (err) {
      if (next.depth === 0) {
        throw err;
      }
      skippedCount += 1;
      continue;
    }

    const finalCanonicalUrl = canonicalizeUrl(response.url);
    const parsedFinal = new URL(response.url);
    if (
      parsedFinal.origin !== seedOrigin ||
      isRobotsDisallowed(
        `${parsedFinal.pathname}${parsedFinal.search}`,
        robotsRules,
      ) ||
      (finalCanonicalUrl !== next.url && visited.has(finalCanonicalUrl))
    ) {
      skippedCount += 1;
      continue;
    }
    visited.add(finalCanonicalUrl);

    if (response.status < 200 || response.status >= 300) {
      skippedCount += 1;
      continue;
    }

    const contentType = getHeaderContentType(response.headers);
    const isHtml =
      contentType === "text/html" || contentType === "application/xhtml+xml";
    const isPlain = contentType === "text/plain";
    if (!isHtml && !isPlain) {
      skippedCount += 1;
      continue;
    }

    const rawBody = response.bodyBuffer.toString("utf8");
    const { title, textContent } = isHtml
      ? extractTitleAndTextFromHtml(rawBody)
      : { title: next.url, textContent: rawBody.trim() };

    if (textContent.length > 0) {
      pages.push({
        url: finalCanonicalUrl,
        depth: next.depth,
        title: title || response.url,
        textContent,
        contentType,
      });
    } else {
      skippedCount += 1;
    }

    if (isHtml && next.depth < maxDepth) {
      const links = extractSameOriginLinks(rawBody, response.url, seedOrigin);
      // Preferred links first, so the cap below never drops them for the
      // many product links a store page lists before its footer.
      const discovered = input.prioritize
        ? [
            ...links.filter((link) => input.prioritize?.(link)),
            ...links.filter((link) => !input.prioritize?.(link)),
          ]
        : links;
      for (const link of discovered) {
        if (!visited.has(link) && visited.size < maxPages * 3) {
          visited.add(link);
          queue.push({ url: link, depth: next.depth + 1 });
        }
      }
    }
  }

  return {
    seedUrl: startUrl,
    origin: seedOrigin,
    pages,
    skippedCount,
  };
}
