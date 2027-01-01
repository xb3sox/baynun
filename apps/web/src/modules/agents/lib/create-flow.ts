/**
 * Pure helpers for the first run: your business (website, or a few facts by
 * hand), try the agent, go live.
 * The step and the created agent live in the URL so the flow is deep-linkable,
 * survives back/forward and resumes after a refresh.
 */

export const AGENT_LANGUAGES = ["ar", "en"] as const;
export type AgentLanguage = (typeof AGENT_LANGUAGES)[number];

export const FLOW_STEPS = ["start", "knowledge", "preview", "live"] as const;
export type FlowStep = (typeof FLOW_STEPS)[number];

/** After this long the "reading your site" state says it is taking a while. */
export const CRAWL_SLOW_AFTER_MS = 45_000;

/**
 * After a refresh, how long to wait for the lost request's source before
 * offering to read the site again (a crawl is capped at 50 pages).
 */
export const CRAWL_READ_AGAIN_AFTER_MS = 180_000;

const MAX_URL_LENGTH = 2048;
const HOSTNAME_PATTERN =
  /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/;

export type WebsiteUrlCheck =
  | { ok: true; url: string; hostname: string }
  | { ok: false; reason: "empty" | "invalid" };

/**
 * Accepts what people paste ("example.sa", "www.example.sa/about",
 * "https://example.sa") and returns a canonical https/http URL. A missing
 * scheme defaults to https. Hosts the crawler can never read (no dot, IP
 * literals, credentials, other schemes) are rejected here; the server still
 * applies its own SSRF guard.
 */
export function normalizeWebsiteUrl(raw: string): WebsiteUrlCheck {
  const value = raw.trim();
  if (!value) return { ok: false, reason: "empty" };
  if (value.length > MAX_URL_LENGTH || /\s/.test(value)) {
    return { ok: false, reason: "invalid" };
  }

  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(value);
  if (hasScheme && !/^https?:\/\//i.test(value)) {
    return { ok: false, reason: "invalid" };
  }

  let parsed: URL;
  try {
    parsed = new URL(hasScheme ? value : `https://${value}`);
  } catch {
    return { ok: false, reason: "invalid" };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: "invalid" };
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!HOSTNAME_PATTERN.test(hostname) || /^[\d.]+$/.test(hostname)) {
    return { ok: false, reason: "invalid" };
  }

  parsed.hash = "";
  parsed.hostname = hostname;
  return { ok: true, url: parsed.toString(), hostname };
}

/** "About us", then "About us 2": nobody can tell two of one name apart. */
export function freeName(name: string, taken: readonly string[]): string {
  let free = name;
  for (let number = 2; taken.includes(free); number += 1) {
    free = `${name} ${number}`;
  }
  return free;
}

export function isAgentLanguage(value: unknown): value is AgentLanguage {
  return value === "ar" || value === "en";
}

export interface FlowParams {
  step: FlowStep;
  agentId: string | null;
  language: AgentLanguage;
  /** The website the agent was created from, when there is one. */
  site: string | null;
}

/**
 * Reads the flow from the query string. Unknown steps fall back to "start",
 * and the later steps need an agent, so a hand-edited URL never shows a
 * preview with nothing behind it.
 */
export function parseFlowParams(
  params: Pick<URLSearchParams, "get">,
  fallbackLanguage: AgentLanguage,
): FlowParams {
  const rawStep = params.get("step");
  const agentId = params.get("agent")?.trim() || null;
  const rawLanguage = params.get("lang");
  const rawSite = params.get("site");
  const site = rawSite ? normalizeWebsiteUrl(rawSite) : null;

  const step: FlowStep =
    FLOW_STEPS.find((candidate) => candidate === rawStep) ?? "start";

  return {
    step: agentId ? step : "start",
    agentId,
    language: isAgentLanguage(rawLanguage) ? rawLanguage : fallbackLanguage,
    site: site?.ok ? site.url : null,
  };
}

export function buildFlowSearch(params: FlowParams): string {
  const search = new URLSearchParams();
  search.set("step", params.step);
  if (params.agentId) search.set("agent", params.agentId);
  search.set("lang", params.language);
  if (params.site) search.set("site", params.site);
  return `?${search.toString()}`;
}

/** Mirrors the crawler's seed canonicalisation (no hash, no trailing slash). */
export function canonicalSeedUrl(url: string): string {
  const parsed = new URL(url);
  parsed.hash = "";
  if (parsed.pathname.length > 1 && parsed.pathname.endsWith("/")) {
    parsed.pathname = parsed.pathname.slice(0, -1);
  }
  return parsed.toString();
}

/** One website reading belongs to one agent and one seed URL. */
export const crawlKey = (agentId: string, url: string) =>
  `${agentId} ${canonicalSeedUrl(url)}`;

export type CrawlState =
  | { status: "idle" }
  | { status: "queued"; key: string }
  | { status: "reading"; key: string; slow: boolean }
  | { status: "done"; key: string; pagesCount: number; skippedCount: number }
  | { status: "failed"; key: string; reason: string };

/**
 * Where a stored website reading stands. A ready site being read again keeps
 * status "ready" while the new run is queued and after it fails, so its latest
 * job decides; a failed run only counts while the server says nothing has
 * changed the source since (`refreshFailed`).
 */
export function websiteReadingState(source: {
  status: string;
  lastError?: string | null;
  latestJob?: { status: string; error: string | null } | null;
  refreshFailed?: boolean;
}): { status: string; error: string | null } {
  const job = source.latestJob;
  if (job?.status === "queued" || job?.status === "processing") {
    return { status: "pending", error: null };
  }
  if (source.refreshFailed) {
    return { status: "failed", error: job?.error ?? null };
  }
  return { status: source.status, error: source.lastError ?? null };
}

export type CrawlAction =
  | { type: "queue"; key: string }
  | { type: "start"; key: string }
  | { type: "slow"; key: string }
  | { type: "succeed"; key: string; pagesCount: number; skippedCount: number }
  | { type: "fail"; key: string; reason: string }
  | { type: "reset" };

/** The state for this agent and site, or idle when it belongs to another. */
export function crawlStateFor(
  state: CrawlState,
  key: string | null,
): CrawlState {
  return state.status !== "idle" && state.key === key
    ? state
    : { status: "idle" };
}

export function crawlReducer(
  state: CrawlState,
  action: CrawlAction,
): CrawlState {
  if (action.type === "reset") return { status: "idle" };
  if (action.type === "queue") return { status: "queued", key: action.key };

  const current = crawlStateFor(state, action.key);
  switch (action.type) {
    case "start":
      return current.status === "queued"
        ? { status: "reading", key: action.key, slow: false }
        : state;
    case "slow":
      return current.status === "reading" ? { ...current, slow: true } : state;
    case "succeed":
      // Late results for another agent or site are dropped.
      return current.status === "reading" || current.status === "queued"
        ? {
            status: "done",
            key: action.key,
            pagesCount: action.pagesCount,
            skippedCount: action.skippedCount,
          }
        : state;
    case "fail":
      return current.status === "reading" || current.status === "queued"
        ? { status: "failed", key: action.key, reason: action.reason }
        : state;
  }
}
