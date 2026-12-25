/** Direction controls: one inside a name would reorder the text after it. */
const DIRECTION_CONTROLS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/** Text of several lines a person wrote, without what would reverse it. */
export const withoutOverrides = (value: string) =>
  value.replace(/[\u202A-\u202E]/g, "");

/**
 * A value a person typed (a name, an email, a device), for use in a sentence:
 * on one line, and inside Unicode isolates so it keeps its own direction in
 * Arabic and in English. Works in HTML, plain text and subjects alike.
 */
export const personal = (value: string) =>
  `\u2068${value.replace(DIRECTION_CONTROLS, "").replace(/\s+/g, " ").trim()}\u2069`;

/** A code, amount or date read left to right, also inside Arabic. */
export const ltr = (value: string) => `\u2066${value}\u2069`;

/**
 * Props for `<Trans>`: it reads tags in its values as markup, so they are
 * escaped going in and turned back into text on the way out.
 */
export const ESCAPE_VALUES = {
  shouldUnescape: true,
  tOptions: { interpolation: { escapeValue: true } },
} as const;
