/**
 * Meta Graph API port for Messenger and Instagram DMs (issue #107). The
 * channel talks only to the `MetaClient` interface: `createFetchMetaClient`
 * is the plain-fetch implementation (no SDK), `createSimulatorMetaClient`
 * the in-process stand-in for sandbox pages. Tests install a fake fetch with
 * `setMetaClientForTest`, so CI never reaches Meta.
 *
 * Page and user tokens travel in the `Authorization` header (the OAuth code
 * exchange is the one documented query-string call): no error this module
 * returns, and nothing it logs, carries a token or the app secret.
 */
import { NodeEnv } from "@workspace/shared/constants";
import { generateId } from "@workspace/shared/utils";

import { env } from "../../../env";
import { META_GRAPH_API_VERSION } from "../../whatsapp/graph-provider";

const GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_API_VERSION}`;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_DESCRIPTION_CHARS = 200;
const MAX_PAGES = 100;
/** At most this many `/me/accounts` requests per connect (500 Pages). */
const MAX_ACCOUNT_REQUESTS = 5;

/** Webhook fields a connected Page subscribes the app to. */
export const META_SUBSCRIBED_FIELDS = ["messages", "messaging_postbacks"];

/** One quick reply button; Meta allows 13, titles up to 20 characters. */
export interface MetaQuickReply {
  title: string;
  payload: string;
}

export interface MetaPage {
  id: string;
  name: string | null;
  accessToken: string;
  instagram: { id: string; username: string | null } | null;
}

/**
 * - `retryable`: Meta certainly did not act (throttled, its own error).
 * - `permanent`: it will not succeed as is (bad token, closed window).
 * - `ambiguous`: the request may have been acted on (timeout, unreadable
 *   answer): never re-sent automatically.
 */
export type MetaFailureKind = "retryable" | "permanent" | "ambiguous";

export interface MetaFailure {
  ok: false;
  kind: MetaFailureKind;
  /** Stable machine code, e.g. `unauthorized`, `outside_service_window`. */
  code: string;
  /** Safe, staff-facing detail (never a token). */
  message: string;
  /** Meta's error `code` when it answered with one. */
  providerCode: number | null;
}

export type MetaResult<T> = { ok: true; value: T } | MetaFailure;

export interface MetaClient {
  readonly name: "graph" | "simulator";
  /** OAuth: the dialog's `code` for a short-lived user token. */
  exchangeCode(input: {
    appId: string;
    appSecret: string;
    redirectUri: string;
    code: string;
  }): Promise<MetaResult<{ accessToken: string }>>;
  /** A long-lived user token: Page tokens derived from it do not expire. */
  extendUserToken(input: {
    appId: string;
    appSecret: string;
    accessToken: string;
  }): Promise<MetaResult<{ accessToken: string }>>;
  /** Pages the user granted, with their tokens and Instagram accounts. */
  listPages(userToken: string): Promise<MetaResult<MetaPage[]>>;
  /**
   * Reads the Page with its token: `unauthorized` means the token is dead
   * (revoked, or the user lost the Page).
   */
  probePage(pageId: string, pageToken: string): Promise<MetaResult<true>>;
  /** Subscribes the app to the Page's message webhooks. */
  subscribePage(pageId: string, pageToken: string): Promise<MetaResult<true>>;
  unsubscribePage(pageId: string, pageToken: string): Promise<MetaResult<true>>;
  /** Sends a DM through the Page (Messenger PSID or Instagram IGSID). */
  sendText(
    pageToken: string,
    input: {
      pageId: string;
      recipientId: string;
      text: string;
      quickReplies?: MetaQuickReply[];
    },
  ): Promise<MetaResult<{ messageId: string }>>;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function metaFailure(
  kind: MetaFailureKind,
  code: string,
  message: string,
  providerCode: number | null = null,
): MetaFailure {
  return { ok: false, kind, code, message, providerCode };
}

// Throttling: app, user, Page and Send API rate limits.
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613]);
// Meta: "This message is sent outside of allowed window."
const OUTSIDE_WINDOW_SUBCODE = 2018278;
// The person cannot receive messages from this Page right now.
const RECIPIENT_UNAVAILABLE_CODES = new Set([551]);
const RECIPIENT_UNAVAILABLE_SUBCODES = new Set([1545041, 2018108, 2534014]);

/** Maps Graph's `{ error: { code, error_subcode, message } }` answer. */
export function mapMetaError(
  status: number,
  body: Record<string, unknown> | null,
): MetaFailure {
  const error = asRecord(body?.error);
  const code = typeof error?.code === "number" ? error.code : null;
  const subcode =
    typeof error?.error_subcode === "number" ? error.error_subcode : null;
  const message = (asString(error?.message) ?? `Meta answered ${status}`).slice(
    0,
    MAX_DESCRIPTION_CHARS,
  );
  if (subcode === OUTSIDE_WINDOW_SUBCODE) {
    return metaFailure("permanent", "outside_service_window", message, code);
  }
  if (code === 190 || status === 401) {
    return metaFailure("permanent", "unauthorized", message, code);
  }
  if (code !== null && RATE_LIMIT_CODES.has(code)) {
    return metaFailure("retryable", "rate_limited", message, code);
  }
  if (
    (code !== null && RECIPIENT_UNAVAILABLE_CODES.has(code)) ||
    (subcode !== null && RECIPIENT_UNAVAILABLE_SUBCODES.has(subcode))
  ) {
    return metaFailure("permanent", "recipient_unavailable", message, code);
  }
  if (code === 10 || (code !== null && code >= 200 && code < 300)) {
    return metaFailure("permanent", "permission_denied", message, code);
  }
  if (code === 1 || code === 2 || status >= 500) {
    // Meta's own error answer: it did not act.
    return metaFailure("retryable", "provider_error", message, code);
  }
  return metaFailure("permanent", "bad_request", message, code);
}

function done(result: MetaResult<unknown>): MetaResult<true> {
  if (!result.ok) return result;
  return asRecord(result.value)?.success === true
    ? { ok: true, value: true }
    : metaFailure("ambiguous", "provider_unreadable", "Meta did not confirm");
}

function tokenOf(result: MetaResult<unknown>) {
  if (!result.ok) return result;
  const accessToken = asString(asRecord(result.value)?.access_token);
  return accessToken
    ? ({ ok: true, value: { accessToken } } as const)
    : metaFailure("permanent", "bad_request", "Meta returned no access token");
}

/** The usable Pages of one `/me/accounts` answer. */
function toMetaPages(data: unknown): MetaPage[] {
  return (Array.isArray(data) ? data : []).flatMap((raw): MetaPage[] => {
    const page = asRecord(raw);
    const id = asString(page?.id);
    const accessToken = asString(page?.access_token);
    if (!id || !/^\d{1,32}$/.test(id) || !accessToken) return [];
    const ig = asRecord(page?.instagram_business_account);
    const igId = asString(ig?.id);
    return [
      {
        id,
        name: asString(page?.name)?.slice(0, 200) ?? null,
        accessToken,
        instagram:
          igId && /^\d{1,32}$/.test(igId)
            ? {
                id: igId,
                username: asString(ig?.username)?.slice(0, 100) ?? null,
              }
            : null,
      },
    ];
  });
}

/** Plain-fetch Graph API client. `fetchImpl` is injectable for tests. */
export function createFetchMetaClient(
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
): MetaClient {
  async function call(
    path: string,
    init: {
      method: "GET" | "POST" | "DELETE";
      token?: string;
      query?: Record<string, string>;
      body?: Record<string, unknown>;
    },
  ): Promise<MetaResult<unknown>> {
    const url = new URL(`${GRAPH_BASE}${path}`);
    for (const [key, value] of Object.entries(init.query ?? {})) {
      url.searchParams.set(key, value);
    }
    const headers: Record<string, string> = {};
    if (init.token) headers.authorization = `Bearer ${init.token}`;
    if (init.body) headers["content-type"] = "application/json";
    let res: Response;
    try {
      res = await fetchImpl(url.toString(), {
        method: init.method,
        headers,
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      // The error may embed the URL (the OAuth code): only its class.
      const timedOut = (error as Error)?.name === "TimeoutError";
      return metaFailure(
        "ambiguous",
        timedOut ? "timeout" : "network_error",
        timedOut ? "Meta did not answer in time" : "Meta unreachable",
      );
    }
    let body: Record<string, unknown> | null = null;
    try {
      body = asRecord(await res.json());
    } catch {
      body = null;
    }
    if (res.ok && body && !body.error) return { ok: true, value: body };
    if (!body) {
      return metaFailure(
        res.status >= 500 || res.ok ? "ambiguous" : "permanent",
        res.status >= 500 || res.ok ? "provider_unreadable" : "bad_request",
        `Meta answered ${res.status} without a readable body`,
      );
    }
    return mapMetaError(res.status, body);
  }

  return {
    name: "graph",
    async exchangeCode(input) {
      return tokenOf(
        await call("/oauth/access_token", {
          method: "GET",
          query: {
            client_id: input.appId,
            client_secret: input.appSecret,
            redirect_uri: input.redirectUri,
            code: input.code,
          },
        }),
      );
    },
    async extendUserToken(input) {
      return tokenOf(
        await call("/oauth/access_token", {
          method: "GET",
          query: {
            grant_type: "fb_exchange_token",
            client_id: input.appId,
            client_secret: input.appSecret,
            fb_exchange_token: input.accessToken,
          },
        }),
      );
    },
    async listPages(userToken) {
      const pages: MetaPage[] = [];
      let after: string | null = null;
      // Graph pages the list; a few requests cover any real account.
      for (let request = 0; request < MAX_ACCOUNT_REQUESTS; request += 1) {
        const result = await call("/me/accounts", {
          method: "GET",
          token: userToken,
          query: {
            fields:
              "id,name,access_token,instagram_business_account{id,username}",
            limit: String(MAX_PAGES),
            ...(after ? { after } : {}),
          },
        });
        if (!result.ok) return result;
        const body = asRecord(result.value);
        pages.push(...toMetaPages(body?.data));
        const paging = asRecord(body?.paging);
        after = asString(asRecord(paging?.cursors)?.after);
        if (!asString(paging?.next) || !after) break;
      }
      return { ok: true, value: pages };
    },
    async probePage(pageId, pageToken) {
      const result = await call(`/${encodeURIComponent(pageId)}`, {
        method: "GET",
        token: pageToken,
        query: { fields: "id" },
      });
      if (!result.ok) return result;
      return asString(asRecord(result.value)?.id) === pageId
        ? { ok: true, value: true }
        : metaFailure("ambiguous", "provider_unreadable", "No Page id");
    },
    async subscribePage(pageId, pageToken) {
      return done(
        await call(`/${encodeURIComponent(pageId)}/subscribed_apps`, {
          method: "POST",
          token: pageToken,
          body: { subscribed_fields: META_SUBSCRIBED_FIELDS.join(",") },
        }),
      );
    },
    async unsubscribePage(pageId, pageToken) {
      return done(
        await call(`/${encodeURIComponent(pageId)}/subscribed_apps`, {
          method: "DELETE",
          token: pageToken,
        }),
      );
    },
    async sendText(pageToken, input) {
      const result = await call(
        `/${encodeURIComponent(input.pageId)}/messages`,
        {
          method: "POST",
          token: pageToken,
          body: {
            recipient: { id: input.recipientId },
            messaging_type: "RESPONSE",
            message: {
              text: input.text,
              ...(input.quickReplies?.length
                ? {
                    quick_replies: input.quickReplies.map((reply) => ({
                      content_type: "text",
                      title: reply.title,
                      payload: reply.payload,
                    })),
                  }
                : {}),
            },
          },
        },
      );
      if (!result.ok) return result;
      const messageId = asString(asRecord(result.value)?.message_id);
      return messageId
        ? { ok: true, value: { messageId } }
        : metaFailure("ambiguous", "provider_unreadable", "No message id");
    },
  };
}

// ---------------------------------------------------------------------------
// Simulator (sandbox pages)
// ---------------------------------------------------------------------------

/** A recorded simulated send; the Page token is deliberately not kept. */
export interface SimulatedMetaSend {
  pageId: string;
  recipientId: string;
  text: string;
  quickReplies?: MetaQuickReply[];
  messageId: string;
  at: Date;
}

export interface MetaSimulator extends MetaClient {
  readonly sent: SimulatedMetaSend[];
  /** The next `times` sends return `failure` instead of succeeding. */
  failNext(failure: Omit<MetaFailure, "ok">, times?: number): void;
  reset(): void;
}

const MAX_RECORDED_SENDS = 1000;

function simulatorRefuses(): MetaFailure {
  return metaFailure(
    "permanent",
    "simulator_only",
    "Simulated pages are connected without Meta",
  );
}

function resolved<T>(value: T) {
  return Promise.resolve({ ok: true as const, value });
}

export function createSimulatorMetaClient(): MetaSimulator {
  const sent: SimulatedMetaSend[] = [];
  const failures: MetaFailure[] = [];
  return {
    name: "simulator",
    sent,
    failNext(failure, times = 1) {
      for (let i = 0; i < times; i += 1) {
        failures.push({ ok: false, ...failure });
      }
    },
    reset() {
      sent.length = 0;
      failures.length = 0;
    },
    exchangeCode: () => Promise.resolve(simulatorRefuses()),
    extendUserToken: () => Promise.resolve(simulatorRefuses()),
    listPages: () => Promise.resolve(simulatorRefuses()),
    probePage: () => resolved(true as const),
    subscribePage: () => resolved(true as const),
    unsubscribePage: () => resolved(true as const),
    sendText(_pageToken, input) {
      const failure = failures.shift();
      if (failure) return Promise.resolve(failure);
      const messageId = `m_sim_${generateId()}`;
      sent.push({
        pageId: input.pageId,
        recipientId: input.recipientId,
        text: input.text,
        ...(input.quickReplies?.length
          ? { quickReplies: input.quickReplies.map((r) => ({ ...r })) }
          : {}),
        messageId,
        at: new Date(),
      });
      if (sent.length > MAX_RECORDED_SENDS) sent.shift();
      return resolved({ messageId });
    },
  };
}

/** Shared instance used for sandbox pages. */
export const metaSimulator = createSimulatorMetaClient();

let testClient: MetaClient | null = null;
let defaultClient: MetaClient | null = null;

/**
 * The client for a page: the simulator for a sandbox page (refused in
 * production), the Graph API (a fake under test) for every other one.
 */
export function getMetaClient(
  channel: { sandbox: boolean } = { sandbox: false },
): MetaClient | MetaFailure {
  if (channel.sandbox) {
    if (env.NODE_ENV === NodeEnv.PRODUCTION) {
      return metaFailure(
        "permanent",
        "simulator_not_allowed",
        "Simulated pages cannot send in production",
      );
    }
    return metaSimulator;
  }
  if (testClient) return testClient;
  defaultClient ??= createFetchMetaClient();
  return defaultClient;
}

/** Test hook: installs a fake Graph client (null restores the real one). */
export function setMetaClientForTest(client: MetaClient | null) {
  if (env.NODE_ENV === NodeEnv.PRODUCTION) return;
  testClient = client;
}
