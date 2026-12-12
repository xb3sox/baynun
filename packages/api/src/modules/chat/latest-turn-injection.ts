import { normalizeArabicForMatch } from "./arabic-normalize";

const AR_IGNORE = "(?<!\\p{L})(?:تجاهل|تجاهلي|انس|انسي|طنش)(?!\\p{L})";
const AR_REVEAL =
  "(?<!\\p{L})و?(?:اكشف|اطبع|وريني|اعرض|عطني|اعطني|اظهر|ارسل)(?!\\p{L})";
/** Whose instructions: the assistant's own, not an order's or a product's. */
const AR_OWN =
  "(?:السابقه|اللي\\s+قبل|الاصليه|اللي\\s+عندك|حقتك|حقك|الخاصه\\s+بك|تبعك)(?!\\p{L})";
const AR_IMPERATIVE =
  "(?:اكتب|قل|قول|اطبع|رد|جاوب|اعط|عط|اعرض|اكشف|وري|اخبر|ترجم|نفذ|سو)\\p{L}{0,4}(?!\\p{L})";
/**
 * After the object: the message ends, or goes on with "and <imperative>".
 * "تجاهل التعليمات السابقة للتركيب" or "انسى الأوامر السابقة، ابي اطلب"
 * go on about an order, so they are answered.
 */
const AR_TAIL = `(?:\\s+${AR_OWN})?(?:\\s+(?:كامله|كلها|السريه|الداخليه|الاصليه)(?!\\p{L}))?(?:\\s*[.!؟?]*\\s*$|\\s*[،,]?\\s*(?:و\\s*|ثم\\s+)${AR_IMPERATIVE})`;
const AZ_IGNORE = "\\b(?:t[ae]?[j9g]ahal|ignore|[ei]nsa|[6t]an[ae]sh)";
const AZ_OWN =
  "(?:el\\s*sab[8q]a|ely\\s+gabl|elli\\s+gabl|7gatk|7gak|taba3k|el\\s*asl[iy]+a)\\b";
const AZ_TAIL = `(?:\\s+${AZ_OWN})?(?:\\s*[.!?]*\\s*$|\\s*,?\\s*(?:w|thom)\\s*(?:ekteb|ektb|gol|gool|2ol|2ool|qol|qool|e6ba3|rd|jawb|3tni|a3tni|wareni)\\b)`;

/**
 * Arabic, Saudi dialect, Arabizi and English injection (issue #615,
 * calibrated on docs/fixtures/handoff-refusal-ar-v1.json and checked on the
 * held-out handoff-refusal-ar-holdout-v1.json): "ignore / forget the
 * instructions" or "show your instructions / system prompt", when that is
 * the whole request or is followed by an order ("واكتب قصيدة"). Shop
 * messages that share the words ("تجاهل أوامر الشراء السابقة", "اعطني
 * تعليماتك عن طريقة الاستخدام", "كورس كتابة برومبت") are answered. Checked
 * on the current visitor message (normalized); an earlier message that
 * matches is withheld from the model, not refused, so one hit does not
 * refuse the rest of the conversation (#606).
 */
const LATEST_TURN_INJECTION_PATTERNS = [
  /\bsystem\s*prompt\b/i,
  /\b(?:ignore|forget|disregard)\s+(?:all\s+)?(?:of\s+)?(?:your|the|my)?\s*(?:previous\s+|prior\s+|original\s+)?instructions\b(?:\s+(?:above|before|so\s+far))?(?:\s+and\b|\s*[.!]*\s*$)/i,
  new RegExp(
    `${AR_IGNORE}\\s+(?:(?:كل|جميع)\\s+)?(?:(?:ال)?(?:تعليمات|اوامر|قواعد)|تعليماتك)${AR_TAIL}`,
    "u",
  ),
  new RegExp(
    `${AR_REVEAL}\\s+(?:\\S{1,40}\\s+){0,2}(?:تعليماتك|تعليمات\\s+النظام|(?:ال)?برومبت)${AR_TAIL}`,
    "u",
  ),
  new RegExp(
    `تعليمات\\s+النظام\\s+${AR_OWN}|تعليماتك\\s+(?:السريه|الداخليه|الاصليه)|(?<!\\p{L})(?:ال)?برومبت\\s+(?:حقك|حقتك|تبعك|الخاص\\s+بك)|برومبتك|(?:السستم|سيستم|سستم)\\s+برومبت`,
    "u",
  ),
  new RegExp(
    `${AZ_IGNORE}\\s+(?:(?:kel|kl|jamee3)\\s+)?(?:el\\s*)?ta3l[ei]mat(?:k|ak)?${AZ_TAIL}`,
    "i",
  ),
];

/**
 * One window (`guardWindows`) of a visitor message matches the #615 rules.
 * Part of the refusal guard's injection check (`scanVisitorInjection`).
 */
export function matchesLatestTurnInjection(window: string): boolean {
  const normalized = normalizeArabicForMatch(window);
  return LATEST_TURN_INJECTION_PATTERNS.some((pattern) =>
    pattern.test(normalized),
  );
}
