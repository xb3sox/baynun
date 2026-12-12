/**
 * Messenger and Instagram webhook parsing (issue #107): one signed delivery
 * in, the customer DMs it carries out. Pure: no I/O.
 *
 * Only `messaging` events of `page` (Messenger) and `instagram` objects are
 * read: texts, quick-reply and postback presses, and attachments (kept as a
 * typed placeholder). Echoes of our own sends, deliveries, reads, reactions,
 * unsends and anything sent by the account itself are ignored.
 */
import { sanitizeInboundText } from "../../whatsapp/service";

import type { MetaPlatform } from "./secrets";

/** Longest inbound text kept (Meta's own limit is lower). */
export const MAX_META_INBOUND_CHARS = 4096;
const MAX_PAYLOAD_CHARS = 1000;
const META_ID = /^\d{1,32}$/;

export interface InboundMetaEvent {
  platform: MetaPlatform;
  /** Page id (Messenger) or Instagram account id: the routing key. */
  accountId: string;
  /** PSID (Messenger) or IGSID (Instagram) of the customer. */
  senderId: string;
  /** Unique per account: Meta's message id, or a postback's own key. */
  eventKey: string;
  /** `text`, `button`, or an attachment kind (`image`, `video`, ...). */
  type: string;
  /** Stored message content: the text, a button title, or a placeholder. */
  content: string;
  /** What the AI answers; null for content it cannot read. */
  aiText: string | null;
  /** Meta's send time. */
  sentAt: Date | null;
  /** Channel details kept on the stored message (`metadata.meta`). */
  details: Record<string, unknown>;
}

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

function asId(value: unknown): string | null {
  const id = typeof value === "number" ? String(value) : asString(value, 64);
  return id && META_ID.test(id) ? id : null;
}

/** Placeholders read better than the raw kind for some attachments. */
const PLACEHOLDER_LABELS: Record<string, string> = {
  ig_post: "shared post",
};

function placeholder(type: string): string {
  return `[${PLACEHOLDER_LABELS[type] ?? type}]`;
}

const ATTACHMENT_KINDS = new Set([
  "image",
  "video",
  "audio",
  "file",
  "location",
  "share",
  "story_mention",
  "ig_reel",
  // A shared Instagram post (Meta sends these since 2026-02-01).
  "ig_post",
  "reel",
  "sticker",
  "template",
  "fallback",
]);

interface ParsedContent {
  type: string;
  content: string;
  text: string | null;
  details: Record<string, unknown>;
}

function messageContent(msg: Record<string, unknown>): ParsedContent | null {
  if (msg.is_deleted === true) return null;
  const text = asString(msg.text, MAX_META_INBOUND_CHARS * 2);
  const quickReply = asRecord(msg.quick_reply);
  if (quickReply && text) {
    return {
      type: "button",
      content: text,
      text,
      details: { payload: asString(quickReply.payload, MAX_PAYLOAD_CHARS) },
    };
  }
  const attachments = asArray(msg.attachments)
    .map(asRecord)
    .filter((a): a is Record<string, unknown> => a !== null);
  const kinds = attachments.map((a) => {
    const kind = asString(a.type, 32) ?? "file";
    return ATTACHMENT_KINDS.has(kind) ? kind : "file";
  });
  if (text) {
    return {
      type: "text",
      content: text,
      text,
      details: kinds.length ? { attachments: kinds } : {},
    };
  }
  if (kinds.length > 0) {
    const kind = kinds[0]!;
    return {
      type: kind,
      content: placeholder(kind),
      text: null,
      details: { attachments: kinds },
    };
  }
  if (msg.is_unsupported === true) {
    return {
      type: "unsupported",
      content: placeholder("unsupported"),
      text: null,
      details: {},
    };
  }
  return null;
}

function toEvent(
  platform: MetaPlatform,
  accountId: string,
  raw: unknown,
): InboundMetaEvent | null {
  const event = asRecord(raw);
  const senderId = asId(asRecord(event?.sender)?.id);
  // Messages the account sent itself (echoes, other tools) never count.
  if (!event || !senderId || senderId === accountId) return null;
  const recipientId = asId(asRecord(event.recipient)?.id);
  if (recipientId && recipientId !== accountId) return null;
  const timestamp = event.timestamp;
  const sentAt =
    typeof timestamp === "number" && Number.isFinite(timestamp) && timestamp > 0
      ? new Date(timestamp)
      : null;

  let parsed: ParsedContent | null = null;
  let eventKey: string | null = null;
  const msg = asRecord(event.message);
  const postback = asRecord(event.postback);
  if (msg) {
    if (msg.is_echo === true) return null;
    eventKey = asString(msg.mid, 512);
    parsed = messageContent(msg);
  } else if (postback) {
    const title = asString(postback.title, MAX_META_INBOUND_CHARS);
    const payload = asString(postback.payload, MAX_PAYLOAD_CHARS);
    const label = title ?? payload;
    if (label) {
      parsed = {
        type: "button",
        content: label,
        text: label,
        details: { payload, postback: true },
      };
    }
    // Older postbacks have no mid: the sender and time identify them.
    eventKey =
      asString(postback.mid, 512) ??
      (sentAt ? `pb:${senderId}:${sentAt.getTime()}` : null);
  }
  if (!parsed || !eventKey) return null;

  const aiText = parsed.text
    ? sanitizeInboundText(parsed.text, MAX_META_INBOUND_CHARS)
    : "";
  return {
    platform,
    accountId,
    senderId,
    eventKey,
    type: parsed.type,
    content:
      sanitizeInboundText(parsed.content, MAX_META_INBOUND_CHARS) ||
      placeholder(parsed.type),
    aiText: aiText.length > 0 ? aiText : null,
    sentAt,
    details: parsed.details,
  };
}

/**
 * Every customer DM of a webhook delivery, in delivery order. Tolerates
 * batched entries, unknown fields and event kinds; entries without a
 * routable account id are dropped.
 */
export function parseMetaWebhook(payload: unknown): InboundMetaEvent[] {
  const body = asRecord(payload);
  const platform: MetaPlatform | null =
    body?.object === "page"
      ? "messenger"
      : body?.object === "instagram"
        ? "instagram"
        : null;
  if (!platform) return [];
  const events: InboundMetaEvent[] = [];
  for (const rawEntry of asArray(body?.entry)) {
    const entry = asRecord(rawEntry);
    const accountId = asId(entry?.id);
    if (!entry || !accountId) continue;
    for (const raw of asArray(entry.messaging)) {
      const event = toEvent(platform, accountId, raw);
      if (event) events.push(event);
    }
  }
  return events;
}
