/**
 * Chatwoot Agent Bot protocol (issue #525): webhook signature check, event
 * parsing and the two API calls the bot makes back into Chatwoot (reply,
 * hand off to a person). Pure except for the injected HTTP client, so tests
 * run against recorded webhook fixtures and a fake client.
 *
 * Signatures (Chatwoot 4.13+): `X-Chatwoot-Signature` is `sha256=` +
 * HMAC-SHA256(bot secret, `<X-Chatwoot-Timestamp>.<raw body>`);
 * `X-Chatwoot-Delivery` stays the same across Chatwoot's retries.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import * as z from "zod";

import { safeHttpRequest } from "../../core/safe-http";

/** Replay window for signed deliveries. */
export const CHATWOOT_SIGNATURE_MAX_SKEW_SECONDS = 300;
const STRICT_EPOCH = /^\d{1,12}$/;
const HTTP_TIMEOUT_MS = 10_000;
const HTTP_MAX_BYTES = 256 * 1024;
/** Longest text the bridge stores or sends for one message. */
export const MAX_CHATWOOT_TEXT_CHARS = 4096;

// ---------------------------------------------------------------------------
// Signature
// ---------------------------------------------------------------------------

export function computeChatwootSignature(
  secret: string,
  timestamp: string,
  rawBody: Buffer,
): string {
  const hmac = createHmac("sha256", secret);
  hmac.update(`${timestamp}.`, "utf8");
  hmac.update(rawBody);
  return `sha256=${hmac.digest("hex")}`;
}

export function verifyChatwootSignature(input: {
  secret: string;
  rawBody: Buffer;
  signature: string | undefined;
  timestamp: string | undefined;
  now?: Date;
}): boolean {
  const timestamp = input.timestamp?.trim() ?? "";
  const signature = input.signature?.trim() ?? "";
  if (!input.secret || !signature || !STRICT_EPOCH.test(timestamp)) {
    return false;
  }
  const nowSec = Math.floor((input.now ?? new Date()).getTime() / 1000);
  if (
    Math.abs(nowSec - Number(timestamp)) > CHATWOOT_SIGNATURE_MAX_SKEW_SECONDS
  ) {
    return false;
  }
  const expected = Buffer.from(
    computeChatwootSignature(input.secret, timestamp, input.rawBody),
    "utf8",
  );
  const actual = Buffer.from(signature, "utf8");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

const idSchema = z
  .union([z.number().int().nonnegative(), z.string().regex(/^\d{1,20}$/)])
  .transform(String);

const statusSchema = z.enum(["open", "resolved", "pending", "snoozed"]);
export type ChatwootConversationStatus = z.infer<typeof statusSchema>;

const conversationSchema = z.object({
  id: idSchema,
  display_id: idSchema.optional(),
  status: statusSchema.optional(),
  account_id: idSchema.optional(),
});

// Webhook data names the type; push payloads use the enum's integer.
const MESSAGE_TYPES = ["incoming", "outgoing", "activity", "template"] as const;
const messageTypeSchema = z.union([
  z.enum(MESSAGE_TYPES),
  z
    .number()
    .int()
    .min(0)
    .max(3)
    .transform((n) => MESSAGE_TYPES[n]!),
]);

const messageCreatedSchema = z.object({
  event: z.literal("message_created"),
  id: idSchema,
  content: z.string().nullish(),
  message_type: messageTypeSchema,
  private: z.boolean().optional(),
  sender: z
    .object({
      id: idSchema.optional(),
      name: z.string().nullish(),
      type: z.string().optional(),
    })
    .nullish(),
  account: z.object({ id: idSchema }).optional(),
  conversation: conversationSchema,
  attachments: z
    .array(z.object({ file_type: z.string().max(32).optional() }))
    .optional(),
});

const conversationEventSchema = conversationSchema.extend({
  event: z.enum([
    "conversation_opened",
    "conversation_resolved",
    "conversation_status_changed",
  ]),
  account: z.object({ id: idSchema }).optional(),
});

export type ChatwootBotEvent =
  | {
      kind: "incoming";
      accountId: string | null;
      messageId: string;
      conversationId: string;
      conversationStatus: ChatwootConversationStatus | null;
      contactId: string | null;
      contactName: string | null;
      /** Stored content: the text, or a typed placeholder for media. */
      content: string;
      /** What the AI answers; null for content it cannot read. */
      aiText: string | null;
    }
  | {
      kind: "agent_reply";
      accountId: string | null;
      messageId: string;
      conversationId: string;
      content: string;
    }
  | {
      kind: "status";
      accountId: string | null;
      conversationId: string;
      status: ChatwootConversationStatus;
    }
  | { kind: "ignored"; accountId: string | null; reason: string };

// Bidi overrides/isolates (Trojan Source) and C0/C1 controls except \t \n.
const UNSAFE_CHARS = new RegExp(
  // oxlint-disable-next-line no-control-regex -- intentional: these are stripped
  "[\\u0000-\\u0008\\u000B-\\u001F\\u007F-\\u009F\\u202A-\\u202E\\u2066-\\u2069]",
  "g",
);

export function sanitizeChatwootText(text: string | null | undefined): string {
  return (text ?? "")
    .replace(UNSAFE_CHARS, "")
    .trim()
    .slice(0, MAX_CHATWOOT_TEXT_CHARS);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function ignored(accountId: string | null, reason: string): ChatwootBotEvent {
  return { kind: "ignored", accountId, reason };
}

/**
 * Maps one Agent Bot webhook body to what the bridge acts on. Unknown events
 * and malformed bodies are `ignored` (Chatwoot gets a 2xx, never a retry
 * loop); the account id, when present, is checked by the caller.
 */
export function parseChatwootBotEvent(payload: unknown): ChatwootBotEvent {
  const event = asRecord(payload)?.event;

  if (event === "message_created") {
    const parsed = messageCreatedSchema.safeParse(payload);
    if (!parsed.success) return ignored(null, "invalid_payload");
    const data = parsed.data;
    const accountId = data.account?.id ?? data.conversation.account_id ?? null;
    const conversationId = data.conversation.display_id ?? data.conversation.id;
    if (data.private) return ignored(accountId, "private_note");

    const text = sanitizeChatwootText(data.content);
    if (data.message_type === "incoming") {
      const fileType = data.attachments?.[0]?.file_type;
      const content = text || (fileType ? `[${fileType}]` : "");
      if (!content) return ignored(accountId, "empty_message");
      const contactName = sanitizeChatwootText(data.sender?.name).slice(0, 100);
      return {
        kind: "incoming",
        accountId,
        messageId: data.id,
        conversationId,
        conversationStatus: data.conversation.status ?? null,
        contactId: data.sender?.id ?? null,
        contactName: contactName || null,
        content,
        aiText: text || null,
      };
    }
    // A person replying from the Chatwoot dashboard. The bot's own replies
    // (sender type `agent_bot`) come back here too and are skipped.
    if (
      data.message_type === "outgoing" &&
      data.sender?.type === "user" &&
      text
    ) {
      return {
        kind: "agent_reply",
        accountId,
        messageId: data.id,
        conversationId,
        content: text,
      };
    }
    return ignored(accountId, "not_a_customer_message");
  }

  if (
    event === "conversation_opened" ||
    event === "conversation_resolved" ||
    event === "conversation_status_changed"
  ) {
    const parsed = conversationEventSchema.safeParse(payload);
    if (!parsed.success) return ignored(null, "invalid_payload");
    const data = parsed.data;
    const accountId = data.account?.id ?? data.account_id ?? null;
    const status =
      data.status ??
      (event === "conversation_opened"
        ? "open"
        : event === "conversation_resolved"
          ? "resolved"
          : null);
    if (!status) return ignored(accountId, "no_status");
    return {
      kind: "status",
      accountId,
      conversationId: data.display_id ?? data.id,
      status,
    };
  }

  return ignored(null, "unsupported_event");
}

// ---------------------------------------------------------------------------
// HTTP: replies and handoff
// ---------------------------------------------------------------------------

export interface ChatwootHttpRequest {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body: string;
}

export interface ChatwootHttpResponse {
  status: number;
  body: string;
}

/** Transport seam: SSRF-safe HTTPS in production, a fake in tests. */
export type ChatwootHttp = (
  request: ChatwootHttpRequest,
) => Promise<ChatwootHttpResponse>;

/**
 * DNS-pinned HTTPS to public addresses only, no redirects: the bot token is
 * never sent anywhere but the configured Chatwoot origin.
 */
export const defaultChatwootHttp: ChatwootHttp = async (request) => {
  const res = await safeHttpRequest({
    url: request.url,
    method: request.method,
    headers: request.headers,
    body: request.body,
    timeoutMs: HTTP_TIMEOUT_MS,
    maxBytes: HTTP_MAX_BYTES,
    maxRedirects: 0,
    requireHttps: true,
    sameOriginOnly: true,
  });
  return { status: res.status, body: res.bodyBuffer.toString("utf8") };
};

export interface ChatwootBotCredentials {
  baseUrl: string;
  accountId: string;
  accessToken: string;
}

export type ChatwootCallResult<T> =
  | ({ ok: true } & T)
  | { ok: false; code: string; status: number | null };

function conversationUrl(
  creds: ChatwootBotCredentials,
  conversationId: string,
  action: "messages" | "toggle_status",
): string {
  return `${creds.baseUrl}/api/v1/accounts/${encodeURIComponent(creds.accountId)}/conversations/${encodeURIComponent(conversationId)}/${action}`;
}

async function post(
  http: ChatwootHttp,
  creds: ChatwootBotCredentials,
  url: string,
  body: Record<string, unknown>,
): Promise<ChatwootCallResult<{ body: string }>> {
  try {
    const res = await http({
      url,
      method: "POST",
      headers: {
        "content-type": "application/json",
        api_access_token: creds.accessToken,
      },
      body: JSON.stringify(body),
    });
    if (res.status < 200 || res.status >= 300) {
      return { ok: false, code: "http_error", status: res.status };
    }
    return { ok: true, body: res.body };
  } catch {
    // Network / SSRF refusals: the message carries no credentials.
    return { ok: false, code: "network_error", status: null };
  }
}

const createdMessageSchema = z.object({ id: idSchema });

/** Posts the bot's reply into the Chatwoot conversation. */
export async function sendChatwootBotMessage(
  http: ChatwootHttp,
  creds: ChatwootBotCredentials,
  conversationId: string,
  content: string,
): Promise<ChatwootCallResult<{ messageId: string }>> {
  const res = await post(
    http,
    creds,
    conversationUrl(creds, conversationId, "messages"),
    { content, message_type: "outgoing", private: false },
  );
  if (!res.ok) return res;
  let parsed: unknown;
  try {
    parsed = JSON.parse(res.body);
  } catch {
    parsed = null;
  }
  const created = createdMessageSchema.safeParse(parsed);
  if (!created.success) {
    return { ok: false, code: "invalid_response", status: null };
  }
  return { ok: true, messageId: created.data.id };
}

/**
 * Hands the conversation to a person: `pending` (bot) → `open`, which puts
 * it in the Chatwoot agents' queue.
 */
export async function handOffChatwootConversation(
  http: ChatwootHttp,
  creds: ChatwootBotCredentials,
  conversationId: string,
): Promise<ChatwootCallResult<object>> {
  const res = await post(
    http,
    creds,
    conversationUrl(creds, conversationId, "toggle_status"),
    { status: "open" },
  );
  return res.ok ? { ok: true } : res;
}
