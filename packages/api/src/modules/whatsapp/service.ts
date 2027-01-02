/**
 * WhatsApp Cloud API inbound (issue #65).
 *
 * Payload parsing, signature verification, tenant routing and persistence for
 * the webhook in `webhook.ts` and the development simulator in `router.ts`.
 *
 * Tenant routing: a delivery is resolved ONLY through the `phone_number_id`
 * in each change's metadata, matched against `channel_connection` (unique per
 * number platform-wide). Each change is processed only with its own
 * connection, and only when the request signature verifies with THAT
 * connection's app secret — a payload for one number can never touch another
 * workspace. Idempotency: `message.provider_message_id` is unique, so a
 * replayed Meta delivery stores nothing twice. Outbound sends and their
 * delivery statuses live in `outbox.ts` (issue #66).
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { and, desc, eq, inArray, ne, sql } from "@workspace/db";
import {
  agent,
  channelConnection,
  contact,
  conversation,
  message,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { generateId, HttpException } from "@workspace/shared/utils";

import {
  checkAndConsumeRateLimits,
  throwRateLimitExceeded,
} from "../abuse/rate-limiter";
import { REACHABLE_AGENT_STATUSES } from "../agents/status";
import { matchButton, matchTappedChoice } from "../chat/flows";
import { quickRepliesOf } from "../chat/quick-replies";
import { executeGroundedChatTurn } from "../chat/service";
import {
  AGENT_NOT_LIVE_REASON,
  handOffUnanswered,
  recordVisitorMessage,
} from "../escalation/handoff";
import { handOffMediaOnly } from "../escalation/notice";
import { recordMissionReply } from "../missions/service";
import {
  decryptWorkspaceSecret,
  encryptWorkspaceSecret,
} from "../tools/secrets-vault";
import { enqueueConversationCreated } from "../webhooks/outbox";
import { recordCampaignReply } from "./campaigns";
import { CHOICES_SENT_AS_KEY } from "./graph-provider";
import { applyOptKeyword, classifyOptKeyword, consentTimeOf } from "./opt-out";

export { consentTimeOf };
import { applyWhatsAppStatus } from "./outbox";
import { whatsappSecretAad } from "./provider";
import { findOrCreateWhatsAppThread } from "./thread";
import { whatsappThreadKey } from "./window";

import type { QuickReply } from "../chat/quick-replies";
import type { WhatsAppStatusEvent } from "./outbox";
import type { WhatsAppSecretName } from "./provider";

export { THREAD_CONTINUITY_MS } from "./thread";

type ConnectionRow = typeof channelConnection.$inferSelect;
type RecordedVisitorMessage = Awaited<ReturnType<typeof recordVisitorMessage>>;

/** Meta's own text body limit; also caps forged oversized bodies. */
export const MAX_WHATSAPP_TEXT_CHARS = 4096;
const MAX_PROFILE_NAME_CHARS = 100;
const WEBHOOK_REQUESTS_PER_CONNECTION_PER_MINUTE = 600;
/** Distinct phone numbers one delivery may name (each a lookup and HMAC). */
const MAX_PHONE_NUMBERS_PER_DELIVERY = 10;

export interface InboundWhatsAppMessage {
  providerMessageId: string;
  /** Sender in E.164 form (`+` and digits). */
  from: string;
  profileName: string | null;
  type: string;
  /** Stored message content: the text, or a typed placeholder. */
  content: string;
  /** What the AI answers; null for content it cannot read (media, location). */
  aiText: string | null;
  metadata: Record<string, unknown>;
}

export interface InboundWhatsAppChange {
  phoneNumberId: string;
  messages: InboundWhatsAppMessage[];
  /** Delivery statuses of our outbound messages. */
  statuses: WhatsAppStatusEvent[];
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown, maxLength = 512): string | null {
  return typeof value === "string" && value.length > 0
    ? value.slice(0, maxLength)
    : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// Bidi overrides/isolates (Trojan Source) and C0/C1 controls except \t \n.
const UNSAFE_CHARS = new RegExp(
  // oxlint-disable-next-line no-control-regex -- intentional: these are stripped
  "[\\u0000-\\u0008\\u000B-\\u001F\\u007F-\\u009F\\u202A-\\u202E\\u2066-\\u2069]",
  "g",
);

/** Strips bidi overrides and control characters, then caps the length. */
export function sanitizeInboundText(text: string, maxChars: number): string {
  return text.replace(UNSAFE_CHARS, "").trim().slice(0, maxChars);
}

/** Normalizes a WhatsApp id (`9665...`) to E.164; null if not a phone number. */
export function normalizeWhatsAppPhone(raw: string): string | null {
  const digits = raw.startsWith("+") ? raw.slice(1) : raw;
  return /^\d{6,20}$/.test(digits) ? `+${digits}` : null;
}

/** PII-safe form for logs: only the last two digits stay visible. */
export function maskPhone(phone: string): string {
  return `${"*".repeat(Math.max(0, phone.length - 2))}${phone.slice(-2)}`;
}

export function hashVerifyToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** `X-Hub-Signature-256` = `sha256=` + HMAC-SHA256(app secret, raw body). */
export function computeMetaSignature(rawBody: Buffer, appSecret: string) {
  return `sha256=${createHmac("sha256", appSecret).update(rawBody).digest("hex")}`;
}

export function verifyMetaSignature(
  rawBody: Buffer,
  signatureHeader: string,
  appSecret: string,
): boolean {
  return constantTimeEqual(
    signatureHeader.trim(),
    computeMetaSignature(rawBody, appSecret),
  );
}

export function encryptConnectionSecret(
  workspaceId: string,
  connectionId: string,
  name: WhatsAppSecretName,
  value: string,
): string {
  return encryptWorkspaceSecret(
    workspaceId,
    whatsappSecretAad(connectionId, name),
    value,
  );
}

function decryptAppSecret(conn: ConnectionRow): string | null {
  if (!conn.appSecretEncrypted) return null;
  try {
    return decryptWorkspaceSecret(
      conn.workspaceId,
      whatsappSecretAad(conn.id, "app_secret"),
      conn.appSecretEncrypted,
    );
  } catch {
    logger.warn(
      { connectionId: conn.id },
      "WhatsApp app secret could not be decrypted; refusing its traffic",
    );
    return null;
  }
}

function placeholder(type: string, detail?: string | null): string {
  return detail ? `[${type}] ${detail}` : `[${type}]`;
}

/** Maps one Meta message object to what is stored; null when malformed. */
export function toInboundMessage(
  raw: unknown,
  profileNames: Map<string, string>,
): InboundWhatsAppMessage | null {
  const msg = asRecord(raw);
  const id = asString(msg?.id, 256);
  const fromRaw = asString(msg?.from, 32);
  const from = fromRaw ? normalizeWhatsAppPhone(fromRaw) : null;
  if (!msg || !id || !fromRaw || !from) return null;

  const type = asString(msg.type, 64) ?? "unknown";
  const body = asRecord(msg[type]);
  const metadata: Record<string, unknown> = { channel: "whatsapp", type };
  // Meta's send time (unix seconds): the 24h window and consent order use it.
  const sentAt = Number(asString(msg.timestamp, 16));
  if (Number.isInteger(sentAt) && sentAt > 0) {
    metadata.providerSentAt = new Date(sentAt * 1000).toISOString();
  }
  // The message this one answers (a tap names the reply it was on).
  const contextId = asString(asRecord(msg.context)?.id, 256);
  if (contextId) metadata.contextId = contextId;
  let text: string | null = null;
  let content: string;

  switch (type) {
    case "text": {
      text = asString(asRecord(msg.text)?.body, MAX_WHATSAPP_TEXT_CHARS * 2);
      content = text ?? placeholder(type);
      break;
    }
    case "interactive": {
      const reply =
        asRecord(body?.button_reply) ?? asRecord(body?.list_reply) ?? null;
      text = asString(reply?.title);
      metadata.interactiveType = asString(body?.type, 64);
      metadata.replyId = asString(reply?.id, 256);
      content = text ?? placeholder(type);
      break;
    }
    case "button": {
      text = asString(body?.text);
      metadata.payload = asString(body?.payload, 256);
      content = text ?? placeholder(type);
      break;
    }
    case "image":
    case "video":
    case "audio":
    case "document":
    case "sticker": {
      const caption = asString(body?.caption, MAX_WHATSAPP_TEXT_CHARS * 2);
      metadata.mediaId = asString(body?.id, 256);
      metadata.mimeType = asString(body?.mime_type, 128);
      if (type === "document") metadata.filename = asString(body?.filename);
      text = caption;
      content = caption ?? placeholder(type);
      break;
    }
    case "location": {
      metadata.latitude = asNumber(body?.latitude);
      metadata.longitude = asNumber(body?.longitude);
      metadata.name = asString(body?.name);
      metadata.address = asString(body?.address);
      content = placeholder(
        type,
        [metadata.name, metadata.address].filter(Boolean).join(", ") || null,
      );
      break;
    }
    case "reaction": {
      metadata.emoji = asString(body?.emoji, 32);
      metadata.reactedMessageId = asString(body?.message_id, 256);
      content = placeholder(type, metadata.emoji as string | null);
      break;
    }
    default:
      content = placeholder(type);
  }

  const aiText = text ? sanitizeInboundText(text, MAX_WHATSAPP_TEXT_CHARS) : "";
  const profileName = profileNames.get(fromRaw.replace(/^\+/, ""));
  return {
    providerMessageId: id,
    from,
    profileName: profileName
      ? sanitizeInboundText(profileName, MAX_PROFILE_NAME_CHARS) || null
      : null,
    type,
    content:
      sanitizeInboundText(content, MAX_WHATSAPP_TEXT_CHARS) ||
      placeholder(type),
    aiText: aiText.length > 0 ? aiText : null,
    metadata,
  };
}

const STATUS_VALUES = new Set(["sent", "delivered", "read", "failed"]);

/** Maps one Meta status object; null when malformed or of an unknown kind. */
export function toStatusEvent(raw: unknown): WhatsAppStatusEvent | null {
  const st = asRecord(raw);
  const id = asString(st?.id, 256);
  const status = asString(st?.status, 32);
  if (!id || !status || !STATUS_VALUES.has(status)) return null;
  const firstError = asRecord(asArray(st?.errors)[0]);
  return {
    providerMessageId: id,
    status: status as WhatsAppStatusEvent["status"],
    callbackData: asString(st?.biz_opaque_callback_data, 512),
    error: firstError
      ? {
          code: asNumber(firstError.code),
          title: sanitizeInboundText(
            asString(firstError.title) ?? asString(firstError.message) ?? "",
            300,
          ),
        }
      : null,
  };
}

/**
 * Flattens a Cloud API payload into per-number message and status lists.
 * Tolerates batched entries/changes, unknown fields and message types;
 * changes without a `phone_number_id` are unroutable and dropped.
 */
export function parseWhatsAppPayload(
  payload: unknown,
): InboundWhatsAppChange[] {
  const changes: InboundWhatsAppChange[] = [];
  for (const entry of asArray(asRecord(payload)?.entry)) {
    for (const change of asArray(asRecord(entry)?.changes)) {
      const value = asRecord(asRecord(change)?.value);
      const phoneNumberId = asString(
        asRecord(value?.metadata)?.phone_number_id,
        64,
      );
      if (!value || !phoneNumberId) continue;

      const profileNames = new Map<string, string>();
      for (const c of asArray(value.contacts)) {
        const waId = asString(asRecord(c)?.wa_id, 32);
        const name = asString(asRecord(asRecord(c)?.profile)?.name);
        if (waId && name) profileNames.set(waId.replace(/^\+/, ""), name);
      }

      const messages = asArray(value.messages)
        .map((m) => toInboundMessage(m, profileNames))
        .filter((m): m is InboundWhatsAppMessage => m !== null);
      const statuses = asArray(value.statuses)
        .map(toStatusEvent)
        .filter((s): s is WhatsAppStatusEvent => s !== null);
      changes.push({ phoneNumberId, messages, statuses });
    }
  }
  return changes;
}

/**
 * Log-safe error summary. Driver errors embed query parameters (phone
 * numbers, message text), so only the error class and SQL state are logged.
 */
export function safeErrorInfo(error: unknown): {
  errorName: string;
  errorCode: string | null;
} {
  const err = error as { name?: unknown; code?: unknown; cause?: unknown };
  const cause = (err?.cause ?? null) as { code?: unknown } | null;
  const code = cause?.code ?? err?.code;
  return {
    errorName: typeof err?.name === "string" ? err.name : "Error",
    errorCode: typeof code === "string" ? code : null,
  };
}

function invalidSignature(): HttpException {
  // Same answer for an unknown number and a bad signature: no tenant leak.
  return new HttpException(HttpStatusCode.UNAUTHORIZED, {
    code: "whatsapp.invalid_signature",
    message: "Invalid or missing webhook signature",
  });
}

function isUniqueViolation(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  return (
    cause?.code === "23505" ||
    (error as { code?: unknown } | null)?.code === "23505"
  );
}

// ---------------------------------------------------------------------------
// Verify handshake
// ---------------------------------------------------------------------------

/**
 * Meta's GET handshake: true when the token belongs to a non-disabled
 * WhatsApp connection. A pending connection becomes connected.
 */
export async function verifyWebhookSubscription(
  token: string,
): Promise<boolean> {
  const hash = hashVerifyToken(token);
  const [match] = await db
    .select({
      id: channelConnection.id,
      status: channelConnection.status,
      verifyTokenHash: channelConnection.verifyTokenHash,
    })
    .from(channelConnection)
    .where(
      and(
        eq(channelConnection.type, "whatsapp"),
        eq(channelConnection.verifyTokenHash, hash),
        ne(channelConnection.status, "disabled"),
      ),
    )
    .limit(1);
  if (
    !match?.verifyTokenHash ||
    !constantTimeEqual(match.verifyTokenHash, hash)
  )
    return false;

  if (match.status === "pending") {
    await db
      .update(channelConnection)
      .set({ status: "connected" })
      .where(
        and(
          eq(channelConnection.id, match.id),
          eq(channelConnection.status, "pending"),
        ),
      );
  }
  return true;
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

async function findOrCreateContact(
  workspaceId: string,
  msg: InboundWhatsAppMessage,
) {
  await db
    .insert(contact)
    .values({
      workspaceId,
      phone: msg.from,
      name: msg.profileName,
      channel: "whatsapp",
    })
    .onConflictDoNothing({ target: [contact.workspaceId, contact.phone] });

  const [row] = await db
    .select({ id: contact.id, name: contact.name })
    .from(contact)
    .where(
      and(eq(contact.workspaceId, workspaceId), eq(contact.phone, msg.from)),
    )
    .limit(1);
  if (!row) throw new Error("WhatsApp contact could not be resolved");

  if (!row.name && msg.profileName) {
    await db
      .update(contact)
      .set({ name: msg.profileName })
      .where(and(eq(contact.id, row.id), eq(contact.workspaceId, workspaceId)));
  }
  return row.id;
}

export { whatsappThreadKey };

/**
 * The contact's thread on this connection (see `findOrCreateWhatsAppThread`):
 * a closed one younger than 24h, or holding a campaign message the contact
 * has not answered yet, reopens on ingest.
 */
async function findOrCreateConversation(
  conn: ConnectionRow,
  contactId: string,
): Promise<string> {
  const thread = await db.transaction(async (tx) => {
    const found = await findOrCreateWhatsAppThread(tx, conn, contactId);
    // A customer's new thread is a webhook event (#495), in the same
    // transaction; campaign and mission sends open threads without one.
    if (found.created) {
      await enqueueConversationCreated(tx, {
        workspaceId: conn.workspaceId,
        conversationId: found.id,
        agentId: conn.agentId,
        channel: "whatsapp",
      });
    }
    return found;
  });
  return thread.id;
}

/**
 * Applies the opt-out / opt-in keyword of a STORED message (its stored text
 * and consent time, never the delivery payload); true when it is one.
 * Idempotent, so every delivery of the same provider message may call it.
 */
async function applyStoredKeyword(
  conn: ConnectionRow,
  contactId: string,
  messageId: string,
): Promise<boolean> {
  const [stored] = await db
    .select({
      content: message.content,
      metadata: message.metadata,
      createdAt: message.createdAt,
    })
    .from(message)
    .where(eq(message.id, messageId))
    .limit(1);
  if (
    !stored ||
    stored.metadata?.type !== "text" ||
    // A picked choice is an answer, never a keyword (issue #510).
    typeof stored.metadata.choiceId === "string" ||
    !classifyOptKeyword(stored.content)
  ) {
    return false;
  }
  await applyOptKeyword({
    workspaceId: conn.workspaceId,
    connectionId: conn.id,
    contactId,
    messageId,
    text: stored.content,
    eventAt: consentTimeOf(stored),
  });
  return true;
}

/** A choice's number, typed (Latin or Arabic-Indic digits). */
const CHOICE_NUMBER = /^\s*[0-9٠-٩۰-۹]{1,2}\s*$/;

/** A reply the customer received (its outbox send went out). */
const DELIVERED = ["sent", "delivered", "read"] as const;

/**
 * A tap on a reply's choice (a flow's quick replies or the AI's choices,
 * issues #494 and #510) becomes that choice's full label: WhatsApp shortens
 * a list row's title. The tap names the reply it was on (Meta's context
 * id), whose choice must have the tapped id and title; else the tapped
 * title stays as it came. A typed number is a choice only when the
 * customer's latest received reply listed its choices as numbered text:
 * "2" alone means nothing to the AI or the inbox later. The choice's id
 * and the original text are kept (`metadata.choiceId`, `originalText`).
 */
async function withPickedChoice(
  conversationId: string,
  msg: InboundWhatsAppMessage,
): Promise<InboundWhatsAppMessage> {
  const meta = msg.metadata;
  const original = msg.aiText;
  if (!original) return msg;
  const replyId = typeof meta.replyId === "string" ? meta.replyId : null;
  if (replyId) {
    if (typeof meta.contextId !== "string") return msg;
    const [tapped] = await db
      .select({ metadata: message.metadata })
      .from(message)
      .where(
        and(
          eq(message.conversationId, conversationId),
          eq(message.providerMessageId, meta.contextId),
          inArray(message.senderType, ["agent", "human"]),
        ),
      )
      .limit(1);
    return withChoice(
      msg,
      matchTappedChoice(quickRepliesOf(tapped?.metadata), {
        id: replyId,
        title: original,
      }),
    );
  }
  if (msg.type !== "text" || !CHOICE_NUMBER.test(original)) return msg;
  const [latest] = await db
    .select({ metadata: message.metadata })
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        inArray(message.senderType, ["agent", "human"]),
        inArray(message.deliveryStatus, [...DELIVERED]),
      ),
    )
    .orderBy(desc(message.createdAt))
    .limit(1);
  if (latest?.metadata?.[CHOICES_SENT_AS_KEY] !== "numbered") return msg;
  return withChoice(
    msg,
    matchButton(quickRepliesOf(latest.metadata), original),
  );
}

function withChoice(
  msg: InboundWhatsAppMessage,
  choice: QuickReply | null,
): InboundWhatsAppMessage {
  const label = choice
    ? sanitizeInboundText(choice.label, MAX_WHATSAPP_TEXT_CHARS)
    : "";
  if (!choice || !label) return msg;
  return {
    ...msg,
    content: label,
    aiText: label,
    metadata: {
      ...msg.metadata,
      choiceId: choice.id,
      originalText: msg.aiText,
    },
  };
}

/** Nothing for anyone to read or answer. */
const NOT_CONTENT_TYPES = new Set(["reaction", "system"]);

export interface StoredInboundMessage {
  conversationId: string;
  recorded: RecordedVisitorMessage;
  aiText: string | null;
  /** A photo, voice note or other content without text (issue #1062). */
  isMediaOnly: boolean;
}

/**
 * Stores one inbound message for `conn`'s workspace. Returns null for a
 * replayed provider message id (already stored: nothing happens).
 */
export async function storeInboundMessage(
  conn: ConnectionRow,
  msg: InboundWhatsAppMessage,
): Promise<StoredInboundMessage | null> {
  const [dupe] = await db
    .select({
      id: message.id,
      contactId: conversation.contactId,
      visitorId: conversation.visitorId,
    })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(eq(message.providerMessageId, msg.providerMessageId))
    .limit(1);
  if (dupe) {
    // Meta redelivers when the consent write failed after the message was
    // stored: re-apply it from the stored message and its original consent
    // time (a no-op when it already applied). The retry payload is ignored.
    if (
      dupe.contactId &&
      dupe.visitorId === whatsappThreadKey(conn.id, dupe.contactId)
    ) {
      await applyStoredKeyword(conn, dupe.contactId, dupe.id);
    }
    return null;
  }

  const contactId = await findOrCreateContact(conn.workspaceId, msg);
  const conversationId = await findOrCreateConversation(conn, contactId);
  const answer = await withPickedChoice(conversationId, msg);
  try {
    const recorded = await recordVisitorMessage({
      workspaceId: conn.workspaceId,
      conversationId,
      content: answer.content,
      providerMessageId: answer.providerMessageId,
      metadata: answer.metadata,
    });
    // An opt keyword is recorded, never answered by the AI (see opt-out.ts).
    const isKeyword = await applyStoredKeyword(
      conn,
      contactId,
      recorded.messageId,
    );
    // Counts as a reply to the contact's latest campaign message, if any.
    await recordCampaignReply({
      workspaceId: conn.workspaceId,
      connectionId: conn.id,
      contactId,
    });
    // Makes the contact's open missions on this number judge the reply.
    await recordMissionReply({
      workspaceId: conn.workspaceId,
      channel: "whatsapp",
      targetId: conn.id,
      contactId,
    });
    return {
      conversationId,
      recorded,
      aiText: isKeyword ? null : answer.aiText,
      isMediaOnly:
        !isKeyword && !answer.aiText && !NOT_CONTENT_TYPES.has(answer.type),
    };
  } catch (error) {
    // A concurrent redelivery of the same message won the unique index.
    if (isUniqueViolation(error)) return null;
    throw error;
  }
}

/**
 * Runs the existing chat pipeline on a stored message: the AI answers when
 * the handoff state lets it (reply stored `pending`), otherwise stays silent.
 * Only text the AI can read (text, captions, button titles) starts a turn;
 * a message without text goes to staff.
 */
export async function runAiTurnForStoredMessage(
  conn: ConnectionRow,
  stored: StoredInboundMessage,
  /** Collects work that outlives the turn (usage writes); see the webhook. */
  waitUntil?: (task: Promise<unknown>) => void,
): Promise<void> {
  if (!stored.aiText && !stored.isMediaOnly) return;
  const [foundAgent] = await db
    .select()
    .from(agent)
    .where(
      and(
        eq(agent.id, conn.agentId),
        eq(agent.workspaceId, conn.workspaceId),
        inArray(agent.status, REACHABLE_AGENT_STATUSES),
      ),
    )
    .limit(1);
  // Paused: the chat turn tells the customer the team will reply.
  if (!foundAgent || (foundAgent.status === "paused" && !stored.aiText)) {
    await handOffUnanswered({
      workspaceId: conn.workspaceId,
      conversationId: stored.conversationId,
      channel: "whatsapp",
      recorded: stored.recorded,
      reason: AGENT_NOT_LIVE_REASON,
    });
    return;
  }
  if (!stored.aiText) {
    await handOffMediaOnly({
      workspaceId: conn.workspaceId,
      conversationId: stored.conversationId,
      channel: "whatsapp",
      recorded: stored.recorded,
      agentLanguage: foundAgent.branding?.language,
    });
    return;
  }

  const res = await executeGroundedChatTurn({
    foundAgent,
    workspaceId: conn.workspaceId,
    visitorId: "",
    channel: "whatsapp",
    conversationId: stored.conversationId,
    recordedVisitorMessage: stored.recorded,
    messages: [{ role: "user", content: stored.aiText }],
    waitUntil,
  });
  // The reply is persisted when the stream completes; nothing is sent here.
  await res.text();
}

// ---------------------------------------------------------------------------
// Webhook receiver
// ---------------------------------------------------------------------------

export interface WebhookReceipt {
  /**
   * AI turns to run after the ack, in payload order. `waitUntil` collects
   * each turn's post-stream work (usage writes) for the whole batch.
   */
  turns: Array<(waitUntil?: (task: Promise<unknown>) => void) => Promise<void>>;
  stored: number;
  duplicates: number;
  /** Status events that advanced a message / were stale or unknown. */
  statusesApplied: number;
  statusesIgnored: number;
  /** Messages that failed to store: the request must not be acked 200. */
  failed: number;
  /** Changes for a known connection without a usable app secret. */
  unconfigured: number;
}

/**
 * Authenticates and stores a signed delivery. Throws 401 when no referenced
 * connection verifies the signature (unknown numbers included), 503 when the
 * referenced connections have no app secret configured, 429 when a
 * connection exceeds its inbound rate. Nothing is processed before the
 * signature check passes. A partly processed batch reports `failed` /
 * `unconfigured` so the caller answers non-200 and Meta redelivers (stored
 * messages are then no-ops).
 */
export async function receiveWhatsAppWebhook(input: {
  rawBody: Buffer;
  signature: string;
  payload: unknown;
}): Promise<WebhookReceipt> {
  const changes = parseWhatsAppPayload(input.payload);
  const referenced = [...new Set(changes.map((c) => c.phoneNumberId))];
  // Bounds what an unverified request costs (lookups and HMACs); changes
  // for numbers past the cap are dropped like unknown ones.
  const phoneNumberIds = referenced.slice(0, MAX_PHONE_NUMBERS_PER_DELIVERY);
  if (referenced.length > phoneNumberIds.length) {
    logger.warn(
      { dropped: referenced.length - phoneNumberIds.length },
      "WhatsApp delivery names too many phone numbers; the rest are dropped",
    );
  }
  const connections =
    phoneNumberIds.length > 0
      ? await db
          .select()
          .from(channelConnection)
          .where(
            and(
              eq(channelConnection.type, "whatsapp"),
              inArray(channelConnection.phoneNumberId, phoneNumberIds),
              ne(channelConnection.status, "disabled"),
            ),
          )
      : [];
  if (connections.length === 0) throw invalidSignature();

  const withSecret = connections
    .map((conn) => ({ conn, appSecret: decryptAppSecret(conn) }))
    .filter(
      (c): c is { conn: ConnectionRow; appSecret: string } =>
        c.appSecret !== null,
    );
  if (withSecret.length === 0) {
    throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
      code: "whatsapp.not_configured",
      message: "WhatsApp webhook is not configured",
    });
  }

  const verified = new Map<string, ConnectionRow>();
  for (const { conn, appSecret } of withSecret) {
    if (verifyMetaSignature(input.rawBody, input.signature, appSecret)) {
      verified.set(conn.phoneNumberId, conn);
    }
  }
  if (verified.size === 0) throw invalidSignature();

  const unconfiguredIds = new Set(
    connections
      .filter((conn) => !withSecret.some((c) => c.conn.id === conn.id))
      .map((conn) => conn.phoneNumberId),
  );
  for (const { conn } of withSecret) {
    if (!verified.has(conn.phoneNumberId)) {
      // Known number, wrong signature, inside an otherwise valid batch.
      logger.warn(
        { connectionId: conn.id },
        "WhatsApp change dropped: signature does not match its connection",
      );
    }
  }

  for (const conn of verified.values()) {
    const outcome = await checkAndConsumeRateLimits([
      {
        scope: "workspace",
        key: `whatsapp:webhook:${conn.id}`,
        limit: WEBHOOK_REQUESTS_PER_CONNECTION_PER_MINUTE,
        windowMs: 60_000,
      },
    ]);
    if (!outcome.allowed && outcome.exceeded) {
      throwRateLimitExceeded(outcome.exceeded);
    }
  }

  const receipt: WebhookReceipt = {
    turns: [],
    stored: 0,
    duplicates: 0,
    statusesApplied: 0,
    statusesIgnored: 0,
    failed: 0,
    unconfigured: 0,
  };
  // Run last: their handoff would silence the AI for text in the same batch.
  const mediaTurns: WebhookReceipt["turns"] = [];
  for (const change of changes) {
    const conn = verified.get(change.phoneNumberId);
    // Unknown, disabled or not signed for this connection: never processed.
    if (!conn) {
      if (unconfiguredIds.has(change.phoneNumberId)) receipt.unconfigured += 1;
      continue;
    }
    for (const msg of change.messages) {
      try {
        const stored = await storeInboundMessage(conn, msg);
        if (!stored) {
          receipt.duplicates += 1;
          continue;
        }
        receipt.stored += 1;
        (stored.isMediaOnly ? mediaTurns : receipt.turns).push((waitUntil) =>
          runAiTurnForStoredMessage(conn, stored, waitUntil),
        );
      } catch (error) {
        // One bad message never blocks the rest of the batch; the request
        // is answered non-200 so Meta redelivers it.
        receipt.failed += 1;
        logger.error(
          {
            ...safeErrorInfo(error),
            connectionId: conn.id,
            from: maskPhone(msg.from),
          },
          "WhatsApp inbound message could not be stored",
        );
      }
    }
    // Payload order; out-of-order events are dropped by the monotonic rule.
    for (const status of change.statuses) {
      try {
        const applied = await applyWhatsAppStatus(conn, status);
        if (applied === "applied") receipt.statusesApplied += 1;
        else receipt.statusesIgnored += 1;
      } catch (error) {
        receipt.failed += 1;
        logger.error(
          { ...safeErrorInfo(error), connectionId: conn.id },
          "WhatsApp status could not be applied",
        );
      }
    }
  }
  receipt.turns.push(...mediaTurns);
  return receipt;
}

// ---------------------------------------------------------------------------
// Simulator (development and tests only — gated in router.ts)
// ---------------------------------------------------------------------------

export async function simulateInboundMessage(input: {
  workspaceId: string;
  connectionId: string;
  from: string;
  text: string;
  profileName?: string;
}) {
  const [conn] = await db
    .select()
    .from(channelConnection)
    .where(
      and(
        eq(channelConnection.id, input.connectionId),
        eq(channelConnection.workspaceId, input.workspaceId),
        ne(channelConnection.status, "disabled"),
      ),
    )
    .limit(1);
  if (!conn) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "WhatsApp connection not found",
    });
  }

  const from = normalizeWhatsAppPhone(input.from);
  const msg = from
    ? toInboundMessage(
        {
          id: `sim_${generateId()}`,
          from: from.slice(1),
          type: "text",
          text: { body: input.text },
        },
        new Map(input.profileName ? [[from.slice(1), input.profileName]] : []),
      )
    : null;
  if (!msg) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "whatsapp.invalid_message",
      message: "Invalid simulated message",
    });
  }

  const stored = await storeInboundMessage(conn, msg);
  if (!stored) throw new Error("Simulated message id collided");
  await runAiTurnForStoredMessage(conn, stored);

  const [reply] = await db
    .select({
      id: message.id,
      content: message.content,
      deliveryStatus: message.deliveryStatus,
    })
    .from(message)
    .where(
      and(
        eq(message.conversationId, stored.conversationId),
        eq(message.senderType, "agent"),
        sql`${message.createdAt} > (select m.created_at from message m where m.id = ${stored.recorded.messageId})`,
      ),
    )
    .orderBy(desc(message.createdAt))
    .limit(1);

  return {
    conversationId: stored.conversationId,
    messageId: stored.recorded.messageId,
    aiAnswered: Boolean(reply),
    reply: reply ?? null,
  };
}
