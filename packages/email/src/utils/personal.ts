/** Direction controls: one inside a name would reorder the text after it. */
const DIRECTION_CONTROLS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/** Text of several lines a person wrote, without what would reverse it. */
export const withoutOverrides = (value: string) =>
  value.replace(/[\u202A-\u202E]/g, "");

/** Which way a text reads, by its first letter; none in a text without one. */
export const textDirection = (text: string) => {
  const letter = text.match(/\p{L}/u)?.[0];
  if (!letter) return undefined;
  return /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(letter) ? "rtl" : "ltr";
};

/**
 * A value a person typed (a name, an email, a device), for use in a sentence:
 * on one line, and inside Unicode isolates so it keeps its own direction in
 * Arabic and in English. Works in HTML, plain text and subjects alike.
 */
export const personal = (value: string) =>
  `\u2068${value.replace(DIRECTION_CONTROLS, "").replace(/\s+/g, " ").trim()}\u2069`;

/**
 * A name for a mail subject, at most `max` letters as a reader counts them
 * (an Arabic letter with its vowel marks is one).
 */
export const shortName = (value: string, max: number) => {
  const name = value
    .replace(/\p{Cc}+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const letters = [...new Intl.Segmenter().segment(name)];
  if (letters.length <= max) return name;
  return `${letters
    .slice(0, max - 1)
    .map(({ segment }) => segment)
    .join("")
    .trimEnd()}…`;
};

/** A code, amount or date read left to right, also inside Arabic. */
export const ltr = (value: string) => `\u2066${value}\u2069`;

/** Keeps the day, month and year of a date on one line; the rest may wrap. */
export const unbroken = (date: string) =>
  date.replace(/(\d{1,2}) (\p{L}+) (\d{4})/u, "$1\u00a0$2\u00a0$3");
