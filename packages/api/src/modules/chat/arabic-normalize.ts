/**
 * Folds the Arabic spelling variants writers mix freely, so the intent
 * patterns of the chat pipeline (handoff requests, prompt injection) match
 * one form (issue #615): tatweel (U+0640) and harakat (U+064B–U+0652) are
 * removed, أ إ آ become ا, ى becomes ي and ة becomes ه. Latin text is left
 * as is (the patterns are case-insensitive).
 */
export function normalizeArabicForMatch(text: string): string {
  return text
    .replace(/[ـً-ْ]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه");
}
