/**
 * Mail APIs of connected mailboxes (issue #523): Gmail `users.watch`,
 * `history.list` and `messages.get`, and Microsoft Graph subscriptions and
 * messages. Every call goes through an injected `fetch` (tests serve
 * fixtures). Messages become the email channel's `InboundEmail`, so they go
 * through the same validation and quoted-reply stripping as forwarded mail.
 */
import * as z from "zod";

import { ATTEMPT_HEADER, isDeliveryReport, parseBounce } from "../bounce";
import { htmlToText, parseInboundEmail } from "../parse";
import { isMailboxProviderError, mailboxProviderError } from "./providers";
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
  /**
   * Sends an RFC 5322 message (from `buildReplyMime`) as the mailbox. Gmail
   * files it in the thread of `inReplyTo` when it finds that message.
   */
  sendMessage(
    accessToken: string,
    mime: string,
    options?: { inReplyTo?: string | null },
  ): Promise<void>;
}

export interface MailboxReply {
  /** The connected mailbox's address. */
  from: string;
  to: string;
  subject: string;
  text: string;
  /** Our Message-ID, angle brackets included. */
  messageId: string;
  /** Identifies this send if the mail server returns the original headers. */
  attemptId?: string;
  inReplyTo?: string | null;
  references?: string[];
}

// Printable ASCII only (no 8-bit or control bytes in a header).
const PLAIN_ADDRESS = new RegExp(
  String.raw`^[!#-'*+\-./0-9=?A-Z^-~]+@[!#-'*+\-./0-9=?A-Z^-~]+\.[!#-'*+\-./0-9=?A-Z^-~]+$`,
);
// As long as the inbound parser keeps (996), less one: an id alone on a
// folded line (" <id>") then still fits RFC 5322's 998 characters.
const ANGLE_ID = /^<[\x21-\x3b\x3d\x3f-\x7e]{1,995}>$/;
/** RFC 5322 caps a line at 998 characters; folded lines stay far below. */
const FOLD = "\r\n ";
const MAX_SUBJECT_CHARS = 900;
// Bytes of UTF-8 per encoded word: base64 of 45 bytes is 60 characters,
// so `=?UTF-8?B?...?=` stays within RFC 2047's 75.
const ENCODED_WORD_BYTES = 45;

const graphemes = new Intl.Segmenter("und", { granularity: "grapheme" });

/** User-perceived characters (an emoji or a letter with marks stays whole). */
function charactersOf(text: string): string[] {
  return Array.from(graphemes.segment(text), (part) => part.segment);
}

/** UTF-8 chunks of at most `max` bytes, never splitting a character. */
function utf8Chunks(text: string, max: number): string[] {
  const chunks: string[] = [];
  let current = "";
  for (const char of charactersOf(text)) {
    if (Buffer.byteLength(current + char, "utf8") > max) {
      chunks.push(current);
      current = "";
    }
    current += char;
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * A header value on folded lines: CR/LF dropped; printable ASCII as is
 * (folded at spaces), anything else as RFC 2047 encoded words.
 */
function headerText(value: string): string {
  const flat = charactersOf(value.replace(/[\r\n]+/g, " ").trim())
    .slice(0, MAX_SUBJECT_CHARS)
    .join("");
  if (/^[\x20-\x7e]*$/.test(flat)) {
    return flat.replace(
      /(.{1,76})(?: |$)/g,
      (line, part: string, offset: number) =>
        offset + line.length >= flat.length ? part : `${part}${FOLD}`,
    );
  }
  return utf8Chunks(flat, ENCODED_WORD_BYTES)
    .map(
      (chunk) => `=?UTF-8?B?${Buffer.from(chunk, "utf8").toString("base64")}?=`,
    )
    .join(FOLD);
}

/** Whether an address can be written into a reply's headers. */
export function isReplyAddress(value: string): boolean {
  return PLAIN_ADDRESS.test(value.trim());
}

function address(value: string): string {
  if (!isReplyAddress(value)) throw new Error("Invalid reply address");
  return value.trim();
}

function messageIds(values: Array<string | null | undefined>): string[] {
  return values.filter((v): v is string => Boolean(v && ANGLE_ID.test(v)));
}

/**
 * A plain-text reply carrying the thread: our Message-ID, the customer's
 * In-Reply-To and References, so it threads in their mail client and their
 * answer threads back to the conversation. No line passes 998 characters.
 */
export function buildReplyMime(
  reply: MailboxReply,
  date: Date = new Date(),
): string {
  const [messageId] = messageIds([reply.messageId]);
  if (!messageId) throw new Error("Invalid reply Message-ID");
  if (
    reply.attemptId !== undefined &&
    !/^[\w-]{1,100}$/.test(reply.attemptId)
  ) {
    throw new Error("Invalid reply attempt");
  }
  const [inReplyTo] = messageIds([reply.inReplyTo]);
  const references = messageIds(reply.references ?? []).slice(-50);
  const body = Buffer.from(reply.text, "utf8")
    .toString("base64")
    .replace(/.{1,76}/g, "$&\r\n");
  return [
    `From: ${address(reply.from)}`,
    `To: ${address(reply.to)}`,
    `Subject: ${headerText(reply.subject)}`,
    `Date: ${date.toUTCString()}`,
    `Message-ID: ${messageId}`,
    ...(reply.attemptId ? [`${ATTEMPT_HEADER}: ${reply.attemptId}`] : []),
    // One id per folded line: a long id or thread never makes an over-long line.
    ...(inReplyTo ? [`In-Reply-To:${FOLD}${inReplyTo}`] : []),
    ...(references.length > 0
      ? [`References:${FOLD}${references.join(FOLD)}`]
      : []),
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    body,
  ].join("\r\n");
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
  /** Set on attachments only. */
  filename?: string;
  headers?: Array<{ name: string; value: string }>;
  body?: { data?: string };
  parts?: GmailPart[];
}

const gmailPartSchema: z.ZodType<GmailPart> = z.lazy(() =>
  z.object({
    mimeType: z.string().optional(),
    filename: z.string().optional(),
    headers: z.array(gmailHeaderSchema).optional(),
    body: z.object({ data: z.string().optional() }).optional(),
    parts: z.array(gmailPartSchema).max(100).optional(),
  }),
);

const gmailMessageSchema = z.object({
  labelIds: z.array(z.string()).optional(),
  payload: gmailPartSchema,
});

const gmailRawSchema = z.object({ raw: z.string() });

const gmailSearchSchema = z.object({
  messages: z
    .array(z.object({ id: z.string(), threadId: z.string().max(128) }))
    .optional(),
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

function hasFile(part: GmailPart): boolean {
  return Boolean(part.filename) || (part.parts ?? []).some(hasFile);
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
  hasAttachments: z.boolean().optional(),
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

/**
 * Worth retrying (5xx, 429, network, or 401: the token expired mid-sync and
 * the next sync refreshes it); anything else is skipped.
 */
export function isTransient(error: unknown): boolean {
  if (!isMailboxProviderError(error)) return true;
  if (error.code !== "http_error") return false;
  return (
    error.status === null ||
    error.status === 401 ||
    error.status === 429 ||
    error.status >= 500
  );
}

/**
 * Adds what a delivery report says; its raw text is read only for one. One
 * that cannot be read stays an ordinary email.
 */
async function withBounce(
  email: InboundEmail | null,
  contentType: string | undefined,
  readRaw: () => Promise<Buffer>,
): Promise<InboundEmail | null> {
  if (!email || !isDeliveryReport(contentType)) return email;
  try {
    const raw = (await readRaw()).subarray(0, MAX_BODY_BYTES);
    const bounce = parseBounce(raw.toString("utf8"));
    // A notice kept for staff must never prompt an automated reply.
    return bounce ? { ...email, isAutoSubmitted: true, bounce } : email;
  } catch (error) {
    if (isTransient(error)) throw error;
    return email;
  }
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
      /** Sent as is, instead of JSON (Graph's MIME upload). */
      rawBody?: string;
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
        body:
          init.rawBody ??
          (init.body === undefined ? undefined : JSON.stringify(init.body)),
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw mailboxProviderError("http_error");
    }
    return response;
  }

  /** The Gmail thread holding the message with this Message-ID. */
  async function gmailThreadOf(
    accessToken: string,
    messageId: string,
  ): Promise<string | null> {
    if (!ANGLE_ID.test(messageId)) return null;
    const params = new URLSearchParams({
      q: `rfc822msgid:${messageId.slice(1, -1)}`,
      maxResults: "1",
    });
    const found = await json(
      await call(`${GMAIL_API}/messages?${params}`, accessToken),
      gmailSearchSchema,
    );
    return found.messages?.[0]?.threadId ?? null;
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
        const email = parseInboundEmail(
          {
            from: decodeEncodedWords(from),
            subject: decodeEncodedWords(header("subject") ?? ""),
            text: gmailBody(message.payload),
            messageId: header("message-id") ?? "",
            inReplyTo: header("in-reply-to"),
            references: header("references"),
            autoSubmitted: autoSubmittedOf(header),
            hasAttachments: hasFile(message.payload),
          },
          "json",
        );
        return withBounce(email, header("content-type"), async () => {
          const { raw } = await json(
            await call(
              `${GMAIL_API}/messages/${encodeURIComponent(id)}?format=raw`,
              accessToken,
            ),
            gmailRawSchema,
          );
          return Buffer.from(raw, "base64url");
        });
      },
      async sendMessage(accessToken, mime, options) {
        // Gmail threads a sent message only with its threadId (best effort:
        // without it the reply still threads for the customer).
        const threadId = options?.inReplyTo
          ? await gmailThreadOf(accessToken, options.inReplyTo).catch(
              () => null,
            )
          : null;
        const response = await call(`${GMAIL_API}/messages/send`, accessToken, {
          method: "POST",
          body: {
            raw: Buffer.from(mime, "utf8").toString("base64url"),
            ...(threadId ? { threadId } : {}),
          },
        });
        if (!response.ok) {
          throw mailboxProviderError("http_error", response.status);
        }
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
        "isDraft,hasAttachments,subject,from,body,internetMessageId,internetMessageHeaders";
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
      const email = parseInboundEmail(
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
          hasAttachments: message.hasAttachments,
        },
        "json",
      );
      return withBounce(email, header("content-type"), async () => {
        const mime = await call(
          `${GRAPH_API}/me/messages/${encodeURIComponent(id)}/$value`,
          accessToken,
        );
        if (!mime.ok) throw mailboxProviderError("http_error", mime.status);
        return Buffer.from(await mime.arrayBuffer());
      });
    },
    async sendMessage(accessToken, mime) {
      // Graph takes MIME as base64 text; its JSON message only allows
      // "x-" headers, so In-Reply-To / References need the MIME route.
      const response = await call(`${GRAPH_API}/me/sendMail`, accessToken, {
        method: "POST",
        rawBody: Buffer.from(mime, "utf8").toString("base64"),
        headers: { "content-type": "text/plain" },
      });
      if (!response.ok) {
        throw mailboxProviderError("http_error", response.status);
      }
    },
  };
}
