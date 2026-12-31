import { tool } from "ai";
import * as z from "zod";

import { aiCostEvent } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { WEB_LOOKUP_MODEL_PREFIX } from "../billing/entitlements";
import { parseAllowedWebUrl } from "../tools/web-search";
import { neutralizeDirectiveTokens } from "./directives";
import { screenUntrustedResult } from "./injection-guard";
import { isRefusalReply } from "./refusal-guard";
import { UNTRUSTED_DATA_KEY, UNTRUSTED_DATA_NOTICE } from "./untrusted-data";

import type { IWebSearchProvider } from "../core/contracts";
import type { TurnTaint } from "./tool-call-policy";

/**
 * Issue #509: when the knowledge base has no answer, the agent may search
 * the web and read a page. Tool names have capitals, so they never collide
 * with an HTTP action (those are lower-case).
 */
export const WEB_SEARCH_TOOL = "WebSearch";
export const WEB_READ_TOOL = "ReadWebPage";

/** Most web lookups (searches and page reads) one chat turn may make. */
export const CHAT_WEB_MAX_CALLS = 3;

const SEARCH_RESULT_LIMIT = 5;
const MAX_TITLE_CHARS = 200;
const MAX_SNIPPET_CHARS = 300;
const MAX_PAGE_CHARS = 6000;
const MAX_RESULT_CHARS = 8000;
const MAX_FOOTER_SOURCES = 3;

/** One lookup, as logged on the reply (`message.metadata.webLookups`). */
export interface WebLookupCall {
  kind: "search" | "read";
  status: "executed" | "failed" | "denied";
  /** The query, or the page URL. */
  target: string;
  error?: string;
}

export interface WebSource {
  url: string;
  title: string;
}

/** Pages read this turn, and search results the model saw. */
export interface WebTurnSources {
  read: WebSource[];
  found: WebSource[];
}

export interface WebLookupUsage {
  workspaceId: string;
  agentId: string;
  model: string;
  status: "completed" | "errored";
  estimatedCostUsd: number;
}

/** Meters a lookup like any AI spend: an `aiCostEvent` (spend cap, quota). */
async function insertWebLookupUsage(usage: WebLookupUsage): Promise<void> {
  await db.insert(aiCostEvent).values({
    workspaceId: usage.workspaceId,
    agentId: usage.agentId,
    model: usage.model,
    promptTokens: 0,
    completionTokens: 0,
    estimatedCostUsd: usage.estimatedCostUsd.toFixed(6),
    status: usage.status,
  });
}

/**
 * AI SDK tools for a chat turn: `WebSearch`, and `ReadWebPage` for one of
 * its results. Results outside the agent's allow-list never reach the
 * model; a page URL outside it (or not public), or not among this turn's
 * search results, is refused before any request. Each lookup
 * that reaches the backend is metered; lookups past the turn limit or the
 * workspace's monthly quota (`remaining`) are denied without running.
 * Failures are returned to the model as results, never thrown. Results
 * reach the model as data (issue #630): the page schema's fields only, its
 * free text under `untrusted_data`; each one taints the rest of the turn.
 */
export function buildWebToolSet(input: {
  provider: IWebSearchProvider;
  workspaceId: string;
  agentId: string;
  domains: readonly string[];
  /** Lookups the workspace may still make this month. */
  remaining: number;
  costUsdPerLookup: number;
  onCall: (call: WebLookupCall) => void;
  /** Marked once a result reaches the model (issue #630). */
  taint?: TurnTaint;
  recordUsage?: (usage: WebLookupUsage) => Promise<void>;
  signal?: AbortSignal;
}) {
  const record = input.recordUsage ?? insertWebLookupUsage;
  const { provider, domains } = input;
  const read = new Map<string, WebSource>();
  const found = new Map<string, WebSource>();
  // One tool set per turn: this counts the turn's lookups, parallel ones too.
  let calls = 0;

  const reserve = (): string | null => {
    if (calls >= CHAT_WEB_MAX_CALLS) return "tool.call_limit";
    if (calls >= input.remaining) return "web.quota_exceeded";
    calls += 1;
    return null;
  };
  const meter = async (
    kind: WebLookupCall["kind"],
    status: WebLookupUsage["status"],
  ) => {
    const backend =
      kind === "search" ? provider.searchBackend : provider.readerBackend;
    try {
      await record({
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        model: `${WEB_LOOKUP_MODEL_PREFIX}${kind}:${backend}`,
        status,
        estimatedCostUsd: input.costUsdPerLookup,
      });
    } catch (error) {
      logger.error(
        { error, workspaceId: input.workspaceId },
        "Recording web lookup usage failed",
      );
    }
  };
  // The turn's abort (disconnect, takeover) stops a lookup in flight.
  const lookupSignal = (turn: AbortSignal | undefined) =>
    turn && input.signal
      ? AbortSignal.any([turn, input.signal])
      : (turn ?? input.signal);
  const report = (call: WebLookupCall, payload: Record<string, unknown>) => {
    input.onCall(call);
    return toModelResult(payload);
  };

  const tools = {
    [WEB_SEARCH_TOOL]: tool({
      description:
        "Search the web. Use only when <context> has no answer. Returns result URLs, titles and snippets.",
      inputSchema: z.object({
        query: z.string().trim().min(2).max(200).describe("What to search for"),
      }),
      execute: async (
        { query }: { query: string },
        { abortSignal }: { abortSignal?: AbortSignal },
      ) => {
        const base = { kind: "search" as const, target: query };
        const denied = reserve();
        if (denied) {
          return report(
            { ...base, status: "denied", error: denied },
            { status: "denied", error: denied },
          );
        }
        try {
          const hits = await provider.search({
            query,
            domains,
            limit: SEARCH_RESULT_LIMIT,
            signal: lookupSignal(abortSignal),
          });
          await meter("search", "completed");
          const results = hits
            .flatMap((hit) => {
              const url = parseAllowedWebUrl(hit.url, domains);
              return url
                ? [
                    {
                      url: url.href,
                      title: clip(hit.title, MAX_TITLE_CHARS),
                      snippet: clip(hit.snippet, MAX_SNIPPET_CHARS),
                    },
                  ]
                : [];
            })
            .slice(0, SEARCH_RESULT_LIMIT);
          for (const hit of results) {
            if (!found.has(hit.url)) {
              found.set(hit.url, { url: hit.url, title: hit.title });
            }
          }
          input.taint?.mark();
          return report(
            { ...base, status: "executed" },
            {
              status: "executed",
              notice: UNTRUSTED_DATA_NOTICE,
              [UNTRUSTED_DATA_KEY]: { results },
            },
          );
        } catch (error) {
          await meter("search", "errored");
          const code = errorCode(error, "web.search_failed");
          return report(
            { ...base, status: "failed", error: code },
            { status: "failed", error: code },
          );
        }
      },
    }),
    [WEB_READ_TOOL]: tool({
      description:
        "Read one page that WebSearch returned this turn, to answer from it. Cite its URL.",
      inputSchema: z.object({
        url: z.string().trim().min(1).max(2048).describe("The page URL"),
      }),
      execute: async (
        { url }: { url: string },
        { abortSignal }: { abortSignal?: AbortSignal },
      ) => {
        const allowed = parseAllowedWebUrl(url, domains);
        if (!allowed) {
          return report(
            {
              kind: "read",
              target: url,
              status: "denied",
              error: "web.url_not_allowed",
            },
            { status: "denied", error: "web.url_not_allowed" },
          );
        }
        const base = { kind: "read" as const, target: allowed.href };
        // Only a page this turn's search returned (PR #546 review): a URL
        // the model was steered to write (by a page it read, say) could
        // carry the conversation out in its query string.
        if (!found.has(allowed.href)) {
          return report(
            { ...base, status: "denied", error: "web.url_not_in_results" },
            { status: "denied", error: "web.url_not_in_results" },
          );
        }
        const denied = reserve();
        if (denied) {
          return report(
            { ...base, status: "denied", error: denied },
            { status: "denied", error: denied },
          );
        }
        try {
          const page = await provider.readPage({
            url: allowed.href,
            domains,
            signal: lookupSignal(abortSignal),
          });
          await meter("read", "completed");
          const title = clip(page.title, MAX_TITLE_CHARS) || allowed.hostname;
          read.set(allowed.href, { url: allowed.href, title });
          input.taint?.mark();
          return report(
            { ...base, status: "executed" },
            {
              status: "executed",
              url: allowed.href,
              notice: UNTRUSTED_DATA_NOTICE,
              [UNTRUSTED_DATA_KEY]: {
                title,
                text: clipText(page.text, MAX_PAGE_CHARS),
              },
            },
          );
        } catch (error) {
          // Refused before any request (private address, redirect off-list).
          if (
            error instanceof HttpException &&
            error.code?.startsWith("ssrf.")
          ) {
            return report(
              { ...base, status: "denied", error: "web.url_not_allowed" },
              { status: "denied", error: "web.url_not_allowed" },
            );
          }
          await meter("read", "errored");
          const code = errorCode(error, "web.page_unavailable");
          return report(
            { ...base, status: "failed", error: code },
            { status: "failed", error: code },
          );
        }
      },
    }),
  };

  return {
    tools,
    sources: (): WebTurnSources => ({
      read: [...read.values()],
      found: [...found.values()],
    }),
  };
}

/** Sources whose URL the reply cites. */
export function citedWebSources(
  text: string,
  sources: WebTurnSources,
): WebSource[] {
  const seen = new Set<string>();
  return [...sources.read, ...sources.found].filter((source) => {
    if (seen.has(source.url) || !citesUrl(text, source.url)) return false;
    seen.add(source.url);
    return true;
  });
}

/**
 * The sources line appended to a reply that used the web but cites no page
 * URL itself (issue #509: web answers always cite). Pages read come first;
 * without any, the search results. Null for a refusal, an empty reply, a
 * turn without web results, or a reply that already cites one.
 */
export function webCitationFooter(input: {
  visibleText: string;
  sources: WebTurnSources;
  label: string;
  refusalPhrase: string;
}): string | null {
  const text = input.visibleText.trim();
  if (!text || isRefusalReply(text, input.refusalPhrase)) return null;
  const { read, found } = input.sources;
  if (read.length === 0 && found.length === 0) return null;
  if (citedWebSources(text, input.sources).length > 0) return null;
  const listed = (read.length > 0 ? read : found).slice(0, MAX_FOOTER_SOURCES);
  return [input.label, ...listed.map((source) => `- ${source.url}`)].join("\n");
}

/**
 * The turn's reply footer (`StreamGenerationInput.replyFooter`): the
 * sources line after a web answer that cites no page itself. The gateway
 * adds it after the whole reply, streamed or held; an acknowledgement that
 * replaced a held reply gets none.
 */
export function webReplyFooter(input: {
  sources: () => WebTurnSources;
  label: string;
  refusalPhrase: string;
}): (rawModelText: string, replyText: string) => string | null {
  return (_raw, replyText) =>
    webCitationFooter({
      visibleText: replyText,
      sources: input.sources(),
      label: input.label,
      refusalPhrase: input.refusalPhrase,
    });
}

function citesUrl(text: string, url: string): boolean {
  const bare = url.endsWith("/") ? url.slice(0, -1) : url;
  if (text.includes(bare)) return true;
  try {
    return text.includes(decodeURI(bare));
  } catch {
    return false;
  }
}

function clip(value: string, max: number): string {
  const clean = value.replaceAll(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/** Page text keeps its line breaks. */
function clipText(value: string, max: number): string {
  const clean = value
    .replaceAll(/[ \t]+/g, " ")
    .replaceAll(/\n{3,}/g, "\n\n")
    .trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function errorCode(error: unknown, fallback: string): string {
  return error instanceof HttpException ? (error.code ?? fallback) : fallback;
}

/**
 * What the model reads back: injected text withheld, bounded, directive
 * tokens neutralized.
 */
function toModelResult(payload: Record<string, unknown>): string {
  return neutralizeDirectiveTokens(
    screenUntrustedResult(payload, MAX_RESULT_CHARS),
  );
}
