/** Pure helpers for the Telegram channel screens (no React, no network). */

/** Same rule as the API: `<bot id>:<secret>`, as BotFather gives it. */
const BOT_TOKEN = /^\d{5,20}:[A-Za-z0-9_-]{30,100}$/;

/** Limits the API enforces on a staff reply's Telegram extras. */
export const MAX_TELEGRAM_BUTTONS = 8;
export const MAX_TELEGRAM_BUTTON_CHARS = 40;
export const MAX_TELEGRAM_CAPTION_CHARS = 1024;
export const MAX_TELEGRAM_IMAGE_URL_CHARS = 2048;

export interface TelegramBotDraft {
  agentId: string;
  botToken: string;
}

export interface TelegramBotErrors {
  agentId?: "required";
  botToken?: "required" | "invalid";
}

export function validateTelegramBotDraft(
  draft: TelegramBotDraft,
): TelegramBotErrors {
  const errors: TelegramBotErrors = {};
  if (!draft.agentId) errors.agentId = "required";
  const token = draft.botToken.trim();
  if (!token) errors.botToken = "required";
  else if (!BOT_TOKEN.test(token)) errors.botToken = "invalid";
  return errors;
}

/** What staff add to a Telegram reply: an image link and button labels. */
export interface TelegramExtrasDraft {
  imageUrl: string;
  /** One button label per line. */
  buttons: string;
}

export const EMPTY_TELEGRAM_EXTRAS: TelegramExtrasDraft = {
  imageUrl: "",
  buttons: "",
};

export interface TelegramExtrasErrors {
  imageUrl?: "invalid";
  buttons?: "tooMany" | "tooLong";
  caption?: "tooLong";
}

export interface TelegramExtras {
  imageUrl?: string;
  buttons?: string[];
}

/** Non-empty, trimmed labels, one per line. */
export function parseTelegramButtons(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/** Mirrors the API body rules, so staff see the problem before sending. */
export function validateTelegramExtras(
  draft: TelegramExtrasDraft,
  content: string,
): TelegramExtrasErrors {
  const errors: TelegramExtrasErrors = {};
  const imageUrl = draft.imageUrl.trim();
  if (
    imageUrl &&
    (imageUrl.length > MAX_TELEGRAM_IMAGE_URL_CHARS || !isHttpsUrl(imageUrl))
  ) {
    errors.imageUrl = "invalid";
  }
  const buttons = parseTelegramButtons(draft.buttons);
  if (buttons.length > MAX_TELEGRAM_BUTTONS) errors.buttons = "tooMany";
  else if (buttons.some((label) => label.length > MAX_TELEGRAM_BUTTON_CHARS)) {
    errors.buttons = "tooLong";
  }
  // With an image the text travels as its caption.
  if (imageUrl && content.trim().length > MAX_TELEGRAM_CAPTION_CHARS) {
    errors.caption = "tooLong";
  }
  return errors;
}

/** Only the extras that were filled in, so a plain reply stays plain. */
export function buildTelegramExtras(
  draft: TelegramExtrasDraft,
): TelegramExtras {
  const imageUrl = draft.imageUrl.trim();
  const buttons = parseTelegramButtons(draft.buttons);
  return {
    ...(imageUrl ? { imageUrl } : {}),
    ...(buttons.length > 0 ? { buttons } : {}),
  };
}

/** What a stored message carries for Telegram, read from its metadata. */
export interface TelegramMessageParts {
  /** A customer photo the inbox can load through the API. */
  hasInboundImage: boolean;
  /** The customer pressed one of our buttons (the label is the content). */
  isButtonPress: boolean;
  /** Image link a staff reply sent. */
  imageUrl: string | null;
  /** Button labels a staff reply sent. */
  buttons: string[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function telegramPartsOf(metadata: unknown): TelegramMessageParts {
  const root = asRecord(metadata);
  const telegram = asRecord(root?.telegram);
  const buttons = Array.isArray(telegram?.buttons)
    ? telegram.buttons.filter(
        (label): label is string => typeof label === "string",
      )
    : [];
  return {
    hasInboundImage:
      root?.type === "image" && typeof telegram?.fileId === "string",
    isButtonPress: root?.type === "button",
    imageUrl: typeof telegram?.imageUrl === "string" ? telegram.imageUrl : null,
    buttons,
  };
}

/** Same-origin URL of a customer's Telegram photo (members only). */
export function telegramImagePath(
  organizationId: string,
  messageId: string,
): string {
  return `/api/organizations/${encodeURIComponent(organizationId)}/channels/telegram/messages/${encodeURIComponent(messageId)}/image`;
}

/** `t.me` link of a bot, when its username is known. */
export function telegramBotLink(username: string | null): string | null {
  return username ? `https://t.me/${encodeURIComponent(username)}` : null;
}
