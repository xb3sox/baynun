/**
 * Contact-detail redaction shared by the dialect challenge's public page and
 * feedback test cases (issue #611). Pure: no database.
 */

export const REDACTED = "•••";

const DIGIT = "[0-9\u0660-\u0669\u06F0-\u06F9]";
/** Common TLDs a link without a scheme ends in (`shop.example.sa/p`). */
const TLDS =
  "com|net|org|sa|ae|kw|qa|bh|om|eg|io|co|me|app|store|shop|online|site|info|biz|ly|link|gg|xyz|dev|ai|tv";

/**
 * Emails, links (with or without a scheme), handles and phone numbers
 * (7+ digits in Western, Arabic-Indic or Extended Arabic-Indic digits, with
 * spaces, dashes, dots, slashes or brackets between, an optional leading +)
 * are hidden even in a consented message: the public page never shows a way
 * to reach the asker. Order matters: emails go before handles and domains.
 */
const CONTACT_PATTERNS = [
  /[^\s@]+@[^\s@]+\.[^\s@]+/gu,
  /\bhttps?:\/\/\S+|\bwww\.\S+/giu,
  new RegExp(
    `(?<![\\p{L}\\p{N}@.-])(?:[\\p{L}\\p{N}-]+\\.)+(?:${TLDS})(?![\\p{L}\\p{N}-])(?:/\\S*)?`,
    "giu",
  ),
  /@[\p{L}\p{N}_.]*[\p{L}\p{N}_]/gu,
  new RegExp(`[+(]?${DIGIT}(?:[\\s\\-./()]{0,2}${DIGIT}){6,}\\)?`, "gu"),
];

export function redactContactDetails(text: string): string {
  return CONTACT_PATTERNS.reduce(
    (current, pattern) => current.replace(pattern, REDACTED),
    text,
  );
}
