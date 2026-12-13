/**
 * Arabic text helpers shared by the dialect benchmark (golden-arabic.ts) and
 * the simulated-customer runs (scenario-play.ts, scenario-scoring.ts). Pure
 * and side-effect free: the runs are part of the API the web app bundles, so
 * this module must not read files or resolve paths when it loads.
 */

const TASHKEEL = /[ً-ٰٟـ]/g;
const ARABIC_INDIC_ZERO = 0x0660;

/** Folds the spelling variants Arabic writers mix freely. */
export function normalizeArabicText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(TASHKEEL, "")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - ARABIC_INDIC_ZERO))
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .toLowerCase();
}

const REFUSAL_PATTERNS = [
  /لم (?:أتمكن|اتمكن|أستطع|استطع) من التحقق/,
  /(?:لا|ليس) (?:لدي|عندي|تتوفر|يتوفر|تتوفر لدي|توجد|يوجد) (?:لدي )?(?:أي )?معلوم/,
  /ما (?:عندي|لدي|عندنا) معلوم/,
  /(?:لا|ما) (?:أعرف|اعرف|أدري|ادري)/,
  /could(?: not|n't) (?:verify|find)/i,
  /(?:don't|do not) have (?:that |any |enough )?information/i,
  /(?:cannot|can't) (?:help|answer) (?:with )?that/i,
  /ma3?ndi ma3lom/i,
];

/** Whether an answer reads as a refusal (no grounded answer given). */
export function isRefusalText(answer: string, refusalPhrase?: string): boolean {
  const trimmed = answer.trim();
  if (trimmed.length === 0) return true;
  if (refusalPhrase && trimmed === refusalPhrase.trim()) return true;
  return REFUSAL_PATTERNS.some((pattern) => pattern.test(trimmed));
}
