/**
 * Mail APIs of connected mailboxes (issue #523): Gmail `users.watch`,
 * `history.list` and `messages.get`, and Microsoft Graph subscriptions and
 * messages. Every call goes through an injected `fetch` (tests serve
 * fixtures). Messages become the email channel's `InboundEmail`, so they go
 * through the same validation and quoted-reply stripping as forwarded mail.
 */
import * as z from "zod";

import { htmlToText, parseInboundEmail } from "../parse";
import { mailboxProviderError } from "./providers";
import { generateGraphClientState } from "./push-auth";

import type { InboundEmail } from "../parse";
import type { MailboxProvider } from "./config";
import type { MailboxFetch } from "./providers";

export interface MailboxPushTargets {
  /** Gmail: Pub/Sub topic `projects/<p>/topics/<t>` the watch publishes to. */
  gmailTopic?: string;
  /** Outlook: public URL Graph posts notifications to. */
  outlookNotificationUrl?: string;
}

export interface MailboxPushRegistration {
  /** Graph subscription id; null for Gmail (one watch per mailbox). */
  subscriptionId: string | null;
  /** New Graph clientState to store hashed; null when unchanged. */
  clientState: string | null;
  expiresAt: Date;
  /** Gmail history id to resume from; null for Graph. */
  cursor: string | null;
}

export interface MailboxChange {
  id: string;
  /** Cursor that lists this change again: where to resume if it fails. */
  resumeAt: string;
}

export type MailboxChanges =
  | {
      changes: MailboxChange[];
      /** Cursor after every listed change. */
      cursor: string;
    }
  /** The cursor is older than the provider keeps (Gmail ~a week, Graph 410). */
  | { expired: true };

export interface MailboxMailClient {
  /** Starts push, or renews `subscriptionId` (recreated when gone). */
  startPush(
    accessToken: string,
    subscriptionId: string | null,
  ): Promise<MailboxPushRegistration>;
  stopPush(accessToken: string, subscriptionId: string | null): Promise<void>;
  /**
   * INBOX messages added since `cursor`: a Gmail history id, or a Graph
   * delta / next link. Graph without a cursor starts at `since`.
   */
  listChanges(
    accessToken: string,
    cursor: string | null,
    since: Date,
  ): Promise<MailboxChanges>;
  /** The message as an inbound email; null when sent, a draft or unusable. */
  getMessage(accessToken: string, id: string): Promise<InboundEmail | null>;
}

/** A Graph cursor restarting the delta at a time: `since:<ISO date>`. */
export const GRAPH_SINCE_PREFIX = "since:";

const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
const GRAPH_API = "https://graph.microsoft.com/v1.0";
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_HISTORY_PAGES = 5;
// Graph caps mail subscriptions at 10080 minutes; renew well before.
const GRAPH_SUBSCRIPTION_MS = 6 * 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 1_000_000;
const MESSAGE_ID_PATTERN = /^[A-Za-z0-9_=+/-]{1,512}$/;

// ---------------------------------------------------------------------------
// RFC 2047 encoded words (Gmail returns raw header values)
// ---------------------------------------------------------------------------

function decodeBytes(bytes: Uint8Array, charset: string | undefined): string {
  try {
    return new TextDecoder(charset?.trim() || "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

const ENCODED_WORD = /=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/g;

/** `=?UTF-8?B?...?=` / `=?ISO-8859-1?Q?...?=` words decoded. */
export function decodeEncodedWords(value: string): string {
  return value
    .replace(/(=\?[^?\s]+\?[BbQq]\?[^?\s]*\?=)\s+(?==\?)/g, "$1")
    .replace(
      ENCODED_WORD,
      (_word, charset: string, kind: string, text: string) => {
        if (kind.toUpperCase() === "B") {
          return decodeBytes(Buffer.from(text, "base64"), charset);
        }
        const bytes = text
          .replace(/_/g, " ")
          .replace(/=([0-9A-Fa-f]{2})/g, (_m, hex: string) =>
            String.fromCharCode(Number.parseInt(hex, 16)),
          );
        return decodeBytes(Buffer.from(bytes, "latin1"), charset);
      },
    );
}

// ---------------------------------------------------------------------------
// Gmail
// ---------------------------------------------------------------------------

const gmailHeaderSchema = z.object({ name: z.string(), value: z.string() });

interface GmailPart {
  mimeType?: string;
  headers?: Array<{ name: string; value: string }>;
  body?: { data?: string };
  parts?: GmailPart[];
}

const gmailPartSchema: z.ZodType<GmailPart> = z.lazy(() =>
  z.object({
    mimeType: z.string().optional(),
    headers: z.array(gmailHeaderSchema).optional(),
    body: z.object({ data: z.string().optional() }).optional(),
    parts: z.array(gmailPartSchema).max(100).optional(),
  }),
);

const gmailMessageSchema = z.object({
  labelIds: z.array(z.string()).optional(),
  payload: gmailPartSchema,
});

const gmailWatchSchema = z.object({
  historyId: z.union([z.string(), z.number()]),
  expiration: z.coerce.number().int().positive(),
});

const gmailHistorySchema = z.object({
  historyId: z.union([z.string(), z.number()]),
  nextPageToken: z.string().optional(),
  history: z
    .array(
      z.object({
        id: z.union([z.string(), z.number()]),
        messagesAdded: z
          .array(
            z.object({
              message: z.object({
                id: z.string(),
                labelIds: z.array(z.string()).optional(),
              }),
            }),
          )
          .optional(),
      }),
    )
    .optional(),
});

function headerOf(part: GmailPart, name: string): string | undefined {
  const wanted = name.toLowerCase();
  return part.headers?.find((h) => h.name.toLowerCase() === wanted)?.value;
}

function charsetOf(part: GmailPart): string | undefined {
  return /charset="?([^";\s]+)"?/i.exec(
    headerOf(part, "content-type") ?? "",
  )?.[1];
}

/** First body part of `mimeType`, depth first, attachments skipped. */
function findPart(part: GmailPart, mimeType: string): GmailPart | null {
  const disposition = headerOf(part, "content-disposition") ?? "";
  if (/^\s*attachment/i.test(disposition)) return null;
  if (part.mimeType?.toLowerCase() === mimeType && part.body?.data) return part;
  for (const child of part.parts ?? []) {
    const found = findPart(child, mimeType);
    if (found) return found;
  }
  return null;
}

function partText(part: GmailPart): string {
  const bytes = Buffer.from(part.body?.data ?? "", "base64url").subarray(
    0,
    MAX_BODY_BYTES,
  );
  return decodeBytes(bytes, charsetOf(part));
}

function gmailBody(payload: GmailPart): string {
  const plain = findPart(payload, "text/plain");
  if (plain) return partText(plain);
  const html = findPart(payload, "text/html");
  return html ? htmlToText(partText(html)) : "";
}

function autoSubmittedOf(get: (name: string) => string | undefined) {
  const precedence = get("precedence")?.toLowerCase();
  return (
    get("auto-submitted") ??
    (precedence === "bulk" ||
    precedence === "auto_reply" ||
    precedence === "list"
      ? precedence
      : undefined)
  );
}

// ---------------------------------------------------------------------------
// Graph
// ---------------------------------------------------------------------------

const graphSubscriptionSchema = z.object({
  id: z.string().min(1).max(128),
  expirationDateTime: z.string().datetime({ offset: true }),
});

const graphDeltaSchema = z.object({
  value: z.array(
    z.object({
      id: z.string().min(1).max(512),
      "@removed": z.unknown().optional(),
    }),
  ),
  "@odata.nextLink": z.string().url().optional(),
  "@odata.deltaLink": z.string().url().optional(),
});

const graphMessageSchema = z.object({
  isDraft: z.boolean().optional(),
  subject: z.string().nullish(),
  from: z
    .object({
      emailAddress: z.object({
        name: z.string().nullish(),
        address: z.string(),
      }),
    })
    .nullish(),
  body: z.object({ content: z.string().nullish() }).nullish(),
  internetMessageId: z.string().nullish(),
  internetMessageHeaders: z.array(gmailHeaderSchema).nullish(),
});

/** `"Name" <address>` for the email parser; quotes dropped from the name. */
function mailboxString(address: string, name?: string | null): string {
  const display = name?.replace(/["<>\\]/g, "").trim();
  return display ? `"${display}" <${address}>` : address;
}

// ---------------------------------------------------------------------------

async function json<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  if (!response.ok) throw mailboxProviderError("http_error", response.status);
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Falls through to the schema failure.
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw mailboxProviderError("bad_response");
  return parsed.data;
}

function assertMessageId(id: string): void {
  if (!MESSAGE_ID_PATTERN.test(id)) throw mailboxProviderError("bad_response");
}

export function createMailboxMailClient(
  provider: MailboxProvider,
  targets: MailboxPushTargets,
  fetchImpl: MailboxFetch = (url, init) => fetch(url, init),
  now: () => number = Date.now,
): MailboxMailClient {
  async function call(
    url: string,
    accessToken: string,
    init: {
      method?: string;
      body?: unknown;
      headers?: Record<string, string>;
    } = {},
  ): Promise<Response> {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: init.method ?? "GET",
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: "application/json",
          ...(init.body === undefined
            ? {}
            : { "content-type": "application/json" }),
          ...init.headers,
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw mailboxProviderError("http_error");
    }
    return response;
  }

  if (provider === "gmail") {
    return {
      async startPush(accessToken) {
        if (!targets.gmailTopic) throw new Error("Gmail push topic missing");
        const watch = await json(
          await call(`${GMAIL_API}/watch`, accessToken, {
            method: "POST",
            body: {
              topicName: targets.gmailTopic,
              labelIds: ["INBOX"],
              labelFilterBehavior: "INCLUDE",
            },
          }),
          gmailWatchSchema,
        );
        return {
          subscriptionId: null,
          clientState: null,
          expiresAt: new Date(watch.expiration),
          cursor: String(watch.historyId),
        };
      },
      async stopPush(accessToken) {
        const response = await call(`${GMAIL_API}/stop`, accessToken, {
          method: "POST",
        });
        if (!response.ok) {
          throw mailboxProviderError("http_error", response.status);
        }
      },
      async listChanges(accessToken, cursor) {
        if (!cursor || !/^\d{1,32}$/.test(cursor)) return { expired: true };
        const changes: MailboxChange[] = [];
        const seen = new Set<string>();
        let pageToken: string | undefined;
        // Resume point: the last history record read (records come in order).
        let lastRecord = cursor;
        for (let page = 0; page < MAX_HISTORY_PAGES; page += 1) {
          const params = new URLSearchParams({
            startHistoryId: cursor,
            historyTypes: "messageAdded",
            labelId: "INBOX",
            maxResults: "100",
            ...(pageToken ? { pageToken } : {}),
          });
          const response = await call(
            `${GMAIL_API}/history?${params}`,
            accessToken,
          );
          if (response.status === 404) return { expired: true };
          const history = await json(response, gmailHistorySchema);
          for (const entry of history.history ?? []) {
            const resumeAt = lastRecord;
            for (const added of entry.messagesAdded ?? []) {
              const labels = added.message.labelIds ?? [];
              if (labels.includes("SENT") || labels.includes("DRAFT")) continue;
              if (seen.has(added.message.id)) continue;
              seen.add(added.message.id);
              changes.push({ id: added.message.id, resumeAt });
            }
            lastRecord = String(entry.id);
          }
          pageToken = history.nextPageToken;
          // All read: the mailbox's current id. Cut off: the last record
          // read, so the next sync picks up the pages left.
          if (!pageToken) {
            return { changes, cursor: String(history.historyId) };
          }
        }
        return { changes, cursor: lastRecord };
      },
      async getMessage(accessToken, id) {
        assertMessageId(id);
        const message = await json(
          await call(
            `${GMAIL_API}/messages/${encodeURIComponent(id)}?format=full`,
            accessToken,
          ),
          gmailMessageSchema,
        );
        const labels = message.labelIds ?? [];
        if (labels.includes("SENT") || labels.includes("DRAFT")) return null;
        const header = (name: string) => headerOf(message.payload, name);
        const from = header("from");
        if (!from) return null;
        return parseInboundEmail(
          {
            from: decodeEncodedWords(from),
            subject: decodeEncodedWords(header("subject") ?? ""),
            text: gmailBody(message.payload),
            messageId: header("message-id") ?? "",
            inReplyTo: header("in-reply-to"),
            references: header("references"),
            autoSubmitted: autoSubmittedOf(header),
          },
          "json",
        );
      },
    };
  }

  async function createSubscription(accessToken: string) {
    if (!targets.outlookNotificationUrl) {
      throw new Error("Outlook notification URL missing");
    }
    const clientState = generateGraphClientState();
    const subscription = await json(
      await call(`${GRAPH_API}/subscriptions`, accessToken, {
        method: "POST",
        body: {
          changeType: "created",
          notificationUrl: targets.outlookNotificationUrl,
          resource: "me/mailFolders('inbox')/messages",
          expirationDateTime: new Date(
            now() + GRAPH_SUBSCRIPTION_MS,
          ).toISOString(),
          clientState,
        },
      }),
      graphSubscriptionSchema,
    );
    return {
      subscriptionId: subscription.id,
      clientState,
      expiresAt: new Date(subscription.expirationDateTime),
      cursor: null,
    };
  }

  return {
    async startPush(accessToken, subscriptionId) {
      if (!subscriptionId) return createSubscription(accessToken);
      const response = await call(
        `${GRAPH_API}/subscriptions/${encodeURIComponent(subscriptionId)}`,
        accessToken,
        {
          method: "PATCH",
          body: {
            expirationDateTime: new Date(
              now() + GRAPH_SUBSCRIPTION_MS,
            ).toISOString(),
          },
        },
      );
      // Graph drops subscriptions it could not deliver to: start again.
      if (response.status === 404) return createSubscription(accessToken);
      const renewed = await json(response, graphSubscriptionSchema);
      return {
        subscriptionId: renewed.id,
        clientState: null,
        expiresAt: new Date(renewed.expirationDateTime),
        cursor: null,
      };
    },
    async stopPush(accessToken, subscriptionId) {
      if (!subscriptionId) return;
      const response = await call(
        `${GRAPH_API}/subscriptions/${encodeURIComponent(subscriptionId)}`,
        accessToken,
        { method: "DELETE" },
      );
      if (!response.ok && response.status !== 404) {
        throw mailboxProviderError("http_error", response.status);
      }
    },
    async listChanges(accessToken, cursor, connectedAt) {
      const restartAt = cursor?.startsWith(GRAPH_SINCE_PREFIX)
        ? new Date(cursor.slice(GRAPH_SINCE_PREFIX.length))
        : null;
      const since =
        restartAt && !Number.isNaN(restartAt.getTime())
          ? restartAt
          : connectedAt;
      // Only links Graph gave us are followed (the token is sent along).
      let url =
        cursor && cursor.startsWith(`${GRAPH_API}/`)
          ? cursor
          : // OData wants %20, not form encoding's "+", for spaces.
            `${GRAPH_API}/me/mailFolders('inbox')/messages/delta?$select=id&$filter=${encodeURIComponent(
              `receivedDateTime ge ${since.toISOString()}`,
            )}`;
      const changes: MailboxChange[] = [];
      for (let page = 0; page < MAX_HISTORY_PAGES; page += 1) {
        const response = await call(url, accessToken, {
          headers: { prefer: "odata.maxpagesize=50" },
        });
        if (response.status === 410) return { expired: true };
        const delta = await json(response, graphDeltaSchema);
        for (const item of delta.value) {
          if (item["@removed"]) continue;
          changes.push({ id: item.id, resumeAt: url });
        }
        const next = delta["@odata.nextLink"];
        const done = delta["@odata.deltaLink"];
        if (done) return { changes, cursor: done };
        if (!next?.startsWith(`${GRAPH_API}/`)) {
          throw mailboxProviderError("bad_response");
        }
        url = next;
      }
      return { changes, cursor: url };
    },
    async getMessage(accessToken, id) {
      assertMessageId(id);
      const select =
        "isDraft,subject,from,body,internetMessageId,internetMessageHeaders";
      const message = await json(
        await call(
          `${GRAPH_API}/me/messages/${encodeURIComponent(id)}?$select=${select}`,
          accessToken,
          { headers: { prefer: 'outlook.body-content-type="text"' } },
        ),
        graphMessageSchema,
      );
      if (message.isDraft || !message.from) return null;
      const header = (name: string) =>
        message.internetMessageHeaders?.find(
          (h) => h.name.toLowerCase() === name,
        )?.value;
      return parseInboundEmail(
        {
          from: mailboxString(
            message.from.emailAddress.address,
            message.from.emailAddress.name,
          ),
          subject: message.subject ?? "",
          text: (message.body?.content ?? "").slice(0, MAX_BODY_BYTES),
          messageId: message.internetMessageId ?? "",
          inReplyTo: header("in-reply-to"),
          references: header("references"),
          autoSubmitted: autoSubmittedOf(header),
        },
        "json",
      );
    },
  };
}
