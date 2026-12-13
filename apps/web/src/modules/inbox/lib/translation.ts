import type { InboxMessage } from "./types";

/** Messages one translate request may name (the API's limit). */
export const TRANSLATE_BATCH = 20;

/** The member's auto-translate state, as the settings endpoint returns it. */
export interface TranslationSettings {
  available: boolean;
  enabled: boolean;
  language: string | null;
}

/** Translation runs for this member: provider live, feature on, language set. */
export function isTranslating(
  settings: TranslationSettings | undefined,
): settings is TranslationSettings & { language: string } {
  return !!settings?.available && settings.enabled && !!settings.language;
}

/**
 * Customer messages still without a translation for the reader, oldest
 * first, skipping ids already asked for (a failed one is not retried until
 * the thread is opened again), at most one batch.
 */
export function messagesToTranslate(
  messages: Pick<InboxMessage, "id" | "senderType" | "translation">[],
  requested: ReadonlySet<string>,
): string[] {
  return messages
    .filter(
      (m) =>
        m.senderType === "visitor" &&
        m.translation === null &&
        !requested.has(m.id),
    )
    .slice(0, TRANSLATE_BATCH)
    .map((m) => m.id);
}

export interface TranslatedText {
  /** What to show now. */
  text: string;
  /** Whether `text` is the original (what the author typed). */
  showsOriginal: boolean;
  /** How the message was translated, for the caption. */
  kind: "received" | "sent";
  /** The other language: the customer's. */
  messageLanguage: string | null;
}

/**
 * The version of a translated message to show. By default the reader's own
 * language: a customer message's translation, or the staff reply as it was
 * typed. `alternate` flips to the other version (the original customer
 * text, or the translation the customer received). Null: nothing to toggle
 * (no translation, or the customer already writes in the reader's language).
 */
export function translatedText(
  message: Pick<InboxMessage, "content" | "translation">,
  alternate: boolean,
): TranslatedText | null {
  const translation = message.translation;
  if (!translation) return null;
  if (
    !translation.isOriginal &&
    (translation.messageLanguage === translation.language ||
      translation.content === message.content)
  ) {
    return null;
  }
  const readerVersion = !alternate;
  return {
    text: readerVersion ? translation.content : message.content,
    showsOriginal: readerVersion === translation.isOriginal,
    kind: translation.isOriginal ? "sent" : "received",
    messageLanguage: translation.messageLanguage,
  };
}

/** A language's name in the UI language ("ar" in English: "Arabic"). */
export function languageName(code: string, uiLocale: string): string {
  try {
    return (
      new Intl.DisplayNames([uiLocale], { type: "language" }).of(code) ?? code
    );
  } catch {
    return code;
  }
}
