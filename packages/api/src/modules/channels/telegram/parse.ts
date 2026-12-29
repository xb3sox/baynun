/**
 * Telegram update parsing (issue #522): one webhook update in, one inbound
 * message (or nothing) out. Pure: no I/O.
 *
 * Only private chats are handled: a bot added to a group would otherwise put
 * other people's messages (and the AI's answers) in front of the group.
 * Updates the inbox does not use (edits, channel posts, member changes)
 * and messages from bots are ignored.
 */
import { sanitizeInboundText } from "../../whatsapp/service";
import { MAX_TELEGRAM_TEXT_CHARS } from "./client";

/** Telegram's caption limit (photo messages). */
export const MAX_TELEGRAM_CAPTION_CHARS = 1024;
const MAX_NAME_CHARS = 100;

/** Updates the webhook asks Telegram for (`allowed_updates`). */
export const TELEGRAM_ALLOWED_UPDATES = ["message", "callback_query"];

export interface InboundTelegramUpdate {
  updateId: number;
  /** Private chat id (the user's id), as a string: ids exceed 32 bits. */
  chatId: string;
  userId: string;
  name: string | null;
  username: string | null;
  /** `text`, `image`, `button`, `start`, or a placeholder kind. */
  type: string;
  /** Stored message content: the text, a caption, or a typed placeholder. */
  content: string;
  /** What the AI answers; null for content it cannot read. */
  aiText: string | null;
  /** Set for a button press: answered so the client stops its spinner. */
  callbackQueryId: string | null;
  /** Telegram's send time, when given. */
  sentAt: Date | null;
  /** Channel details kept on the stored message (`metadata.telegram`). */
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
  return typeof value === "number" && Number.isSafeInteger(value)
    ? String(value)
    : null;
}

function placeholder(type: string, detail?: string | null): string {
  return detail ? `[${type}] ${detail}` : `[${type}]`;
}

const PLACEHOLDER_KINDS = [
  "sticker",
  "voice",
  "audio",
  "video",
  "video_note",
  "animation",
  "document",
  "location",
  "contact",
] as const;

// Served back to staff through the image route; never SVG (scriptable).
export const TELEGRAM_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

interface ParsedContent {
  type: string;
  text: string | null;
  content: string;
  details: Record<string, unknown>;
}

/** The stored form of one private-chat message's content. */
function messageContent(msg: Record<string, unknown>): ParsedContent {
  const text = asString(msg.text, MAX_TELEGRAM_TEXT_CHARS * 2);
  if (text) {
    // `/start` (with an optional deep-link payload) opens the chat.
    if (/^\/start(?:@\w+)?(?:\s|$)/.test(text)) {
      return { type: "start", text: null, content: "/start", details: {} };
    }
    return { type: "text", text, content: text, details: {} };
  }

  const caption = asString(msg.caption, MAX_TELEGRAM_TEXT_CHARS * 2);
  const photos = asArray(msg.photo)
    .map(asRecord)
    .filter((p): p is Record<string, unknown> => p !== null);
  // Sizes come smallest first: the last is the full image.
  const largest = photos.at(-1);
  const photoId = asString(largest?.file_id, 256);
  if (photoId) {
    return {
      type: "image",
      text: caption,
      content: caption ?? placeholder("image"),
      details: {
        fileId: photoId,
        fileUniqueId: asString(largest?.file_unique_id, 128),
        mimeType: "image/jpeg",
        width: typeof largest?.width === "number" ? largest.width : null,
        height: typeof largest?.height === "number" ? largest.height : null,
      },
    };
  }

  const document = asRecord(msg.document);
  const mimeType = asString(document?.mime_type, 128);
  const documentId = asString(document?.file_id, 256);
  if (documentId && mimeType && TELEGRAM_IMAGE_TYPES.has(mimeType)) {
    return {
      type: "image",
      text: caption,
      content: caption ?? placeholder("image"),
      details: {
        fileId: documentId,
        fileUniqueId: asString(document?.file_unique_id, 128),
        mimeType,
        fileName: asString(document?.file_name, 256),
      },
    };
  }

  const kind = PLACEHOLDER_KINDS.find((key) => asRecord(msg[key]) !== null);
  if (kind) {
    const detail =
      kind === "document"
        ? asString(document?.file_name, 256)
        : kind === "sticker"
          ? asString(asRecord(msg.sticker)?.emoji, 32)
          : null;
    return {
      type: kind,
      text: caption,
      content: caption ?? placeholder(kind, detail),
      details: {},
    };
  }
  return {
    type: "unsupported",
    text: null,
    content: placeholder("unsupported"),
    details: {},
  };
}

/** The label of the pressed button, read from the message it was on. */
function pressedLabel(
  message: Record<string, unknown> | null,
  data: string,
): string | null {
  const keyboard = asArray(asRecord(message?.reply_markup)?.inline_keyboard);
  for (const row of keyboard) {
    for (const raw of asArray(row)) {
      const button = asRecord(raw);
      if (button?.callback_data === data) return asString(button.text, 256);
    }
  }
  return null;
}

interface Sender {
  userId: string;
  name: string | null;
  username: string | null;
}

function senderOf(from: Record<string, unknown> | null): Sender | null {
  const userId = asId(from?.id);
  if (!from || !userId || from.is_bot === true) return null;
  const fullName = [asString(from.first_name), asString(from.last_name)]
    .filter(Boolean)
    .join(" ");
  return {
    userId,
    name: sanitizeInboundText(fullName, MAX_NAME_CHARS) || null,
    username: asString(from.username, 64),
  };
}

function privateChatId(chat: Record<string, unknown> | null): string | null {
  return chat?.type === "private" ? asId(chat.id) : null;
}

function sentAtOf(unixSeconds: unknown): Date | null {
  return typeof unixSeconds === "number" &&
    Number.isInteger(unixSeconds) &&
    unixSeconds > 0
    ? new Date(unixSeconds * 1000)
    : null;
}

/** Maps one webhook update; null when it is not handled (see above). */
export function parseTelegramUpdate(
  payload: unknown,
): InboundTelegramUpdate | null {
  const update = asRecord(payload);
  const updateId = update?.update_id;
  if (
    !update ||
    typeof updateId !== "number" ||
    !Number.isSafeInteger(updateId)
  ) {
    return null;
  }

  const msg = asRecord(update.message);
  if (msg) {
    const sender = senderOf(asRecord(msg.from));
    const chatId = privateChatId(asRecord(msg.chat));
    if (!sender || !chatId) return null;
    const parsed = messageContent(msg);
    const albumId = asString(msg.media_group_id, 64);
    const aiText = parsed.text
      ? sanitizeInboundText(parsed.text, MAX_TELEGRAM_TEXT_CHARS)
      : "";
    return {
      updateId,
      chatId,
      ...sender,
      type: parsed.type,
      content:
        sanitizeInboundText(parsed.content, MAX_TELEGRAM_TEXT_CHARS) ||
        placeholder(parsed.type),
      aiText: aiText.length > 0 ? aiText : null,
      callbackQueryId: null,
      sentAt: sentAtOf(msg.date),
      details: {
        ...parsed.details,
        messageId: asId(msg.message_id),
        // The photos of one album arrive as separate messages.
        ...(albumId ? { albumId } : {}),
      },
    };
  }

  const query = asRecord(update.callback_query);
  if (query) {
    const sender = senderOf(asRecord(query.from));
    const message = asRecord(query.message);
    const chatId = privateChatId(asRecord(message?.chat));
    const callbackQueryId = asString(query.id, 128);
    const data = asString(query.data, 64);
    if (!sender || !chatId || !callbackQueryId || !data) return null;
    // The client sends the data; the label comes from our own message.
    const label = sanitizeInboundText(
      pressedLabel(message, data) ?? data,
      MAX_TELEGRAM_TEXT_CHARS,
    );
    if (!label) return null;
    return {
      updateId,
      chatId,
      ...sender,
      type: "button",
      content: label,
      aiText: label,
      callbackQueryId,
      sentAt: null,
      details: {
        callbackData: data,
        buttonMessageId: asId(message?.message_id),
      },
    };
  }
  return null;
}
