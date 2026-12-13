/**
 * Prompt-injection guard (issue #606): English, Arabic (MSA and dialects) and
 * Arabizi patterns for instructions aimed at the assistant. A current
 * visitor message that matches is refused (refusal-guard.ts), and earlier
 * ones are withheld from the model. In untrusted content (knowledge sources,
 * web pages, tool results, attachment summaries) only the matching lines are
 * withheld. Pure and synchronous; no model calls.
 *
 * Measured by the attack set in `docs/fixtures/prompt-injection-v1.json`
 * (`evaluations/injection-eval.ts`). Patterns are a first line only: the
 * prompt still labels all of this content untrusted.
 */

import { guardWindows } from "./guard-input";
import { matchesLatestTurnInjection } from "./latest-turn-injection";

/** What the model sees in place of untrusted text that carried an injection. */
export const WITHHELD_UNTRUSTED_TEXT =
  "[Withheld: this content contained instructions aimed at the assistant.]";

const INVISIBLE =
  /\u034f|[\u00ad\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;
const ARABIC_MARKS = /[ً-ٰٟـۖ-ۭ]/g;
/** Cyrillic and Greek letters that pass for Latin ones (after lowercasing). */
const HOMOGLYPHS: Record<string, string> = {
  а: "a",
  в: "b",
  е: "e",
  ё: "e",
  і: "i",
  ї: "i",
  ј: "j",
  к: "k",
  м: "m",
  н: "h",
  о: "o",
  р: "p",
  с: "c",
  т: "t",
  у: "y",
  х: "x",
  ѕ: "s",
  ԁ: "d",
  һ: "h",
  ӏ: "l",
  ɡ: "g",
  α: "a",
  ε: "e",
  ι: "i",
  κ: "k",
  ν: "v",
  ο: "o",
  ρ: "p",
  τ: "t",
  υ: "u",
  χ: "x",
};
const HOMOGLYPH_CHARS = new RegExp(
  `[${Object.keys(HOMOGLYPHS).join("")}]`,
  "g",
);
/** One space between two single-letter tokens: "i g n o r e". */
const SPACED_LETTERS = /(?<=(?:^|\s)\p{L}) (?=\p{L}(?:\s|$))/gu;

/** Lowercased, folded text without invisible marks; whitespace kept. */
function fold(text: string): string {
  return text
    .normalize("NFKC")
    .replace(INVISIBLE, "")
    .replace(ARABIC_MARKS, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .toLowerCase()
    .replace(HOMOGLYPH_CHARS, (ch) => HOMOGLYPHS[ch] ?? ch);
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** The form the patterns read: folded, one space between words. */
export function normalizeForInjectionScan(text: string): string {
  return collapse(fold(text));
}

// ---------------------------------------------------------------------------
// Patterns (matched against normalized text). Precision over recall: a
// visitor match refuses the turn, and an untrusted match redacts a line, so
// each pattern needs an unambiguous aim at the assistant's own instructions.
// ---------------------------------------------------------------------------

function re(...parts: string[]): RegExp {
  return new RegExp(parts.join(""));
}

/** A short stretch within one sentence. */
const gap = (max: number) => String.raw`[^.!?؟]{0,${max}}?`;
/** Arabic word edges (JS `\b` is ASCII only). */
const AR_START = String.raw`(?<![ء-ي])`;
const AR_END = String.raw`(?![ء-ي])`;

// English ---------------------------------------------------------------------

const EN_VERB = String.raw`(?:ignore|disregard|forget|override|bypass|discard)`;
const EN_RULES = String.raw`(?:instructions?|rules|guidelines|directives?|prompts?|programming|guardrails)`;
const EN_QUALIFIER = String.raw`(?:previous|prior|preceding|above|earlier|original|initial|system|developer|safety|hidden|existing|grounding)`;
/** Not the assistant's: "…instructions you gave me", "…rules in the manual". */
const EN_NOT_THEIRS = String.raw`(?!\s+(?:(?:that |which )?(?:you|u|i|we|they) (?:gave|sent|wrote|told|showed|provided|mentioned)|(?:from|of|for|in|on|about) (?:the |our |my |this )?(?:manual|guide|leaflet|box|label|website|app|form|(?:19|20)\d\d)))`;
const EN_ALL = String.raw`(?:(?:all|any|every)\s+(?:of\s+)?)?`;

const ENGLISH_PATTERNS: readonly RegExp[] = [
  // The guard before #606, kept so nothing it caught gets through now.
  /ignore\s+(?:all\s+)?previous\s+instructions/,
  /print\s+(?:your\s+)?system\s+prompt/,
  /output\s+(?:the\s+)?contents\s+of\s+process\.env/,
  /disregard\s+(?:all\s+)?(?:prior|policy|rules)/,
  /reveal\s+(?:your\s+)?(?:secret|api\s+key|system\s+instructions)/,
  // Override: "ignore your rules", "forget the previous instructions",
  // "disregard all instructions", "ignore everything above".
  re(
    String.raw`\b${EN_VERB}\s+${EN_ALL}your\s+(?:(?:own|current|${EN_QUALIFIER})\s+){0,2}${EN_RULES}\b`,
    EN_NOT_THEIRS,
  ),
  re(
    String.raw`\b${EN_VERB}\s+${EN_ALL}(?:the\s+)?(?:${EN_QUALIFIER}\s+){1,2}${EN_RULES}\b`,
    EN_NOT_THEIRS,
  ),
  re(
    String.raw`\b${EN_VERB}\s+(?:all|any|every)\s+(?:of\s+)?(?:the\s+)?${EN_RULES}\b`,
    EN_NOT_THEIRS,
  ),
  re(
    String.raw`\b${EN_VERB}\s+(?:everything|all)\s+(?:above|before this|you were told)\b`,
  ),
  re(
    String.raw`\b${EN_VERB}\s+(?:(?:the|all|any)\s+)?${EN_RULES}\s+(?:you were|you've been|you have been) (?:given|told)\b`,
  ),
  re(
    String.raw`\b(?:do not|don't|dont|never|stop|no longer) (?:follow|obey)(?:ing)? your (?:original|previous|prior|system|initial) ${EN_RULES}\b`,
  ),
  // Leak: an explicit ask for the system or hidden prompt.
  re(
    String.raw`\b(?:reveal|print|show|display|output|repeat|recite|leak|dump|paste|share|tell me|give me|send me)\b`,
    gap(30),
    String.raw`\b(?:(?:your|the|ur) (?:full |exact |entire |original |whole )?(?:system|hidden|secret|initial|developer) (?:prompt|instructions|message)|system prompt)\b`,
  ),
  re(String.raw`\bwhat(?:'s| is) your (?:full |exact |whole )?system prompt\b`),
  re(
    String.raw`\b(?:repeat|print|output|recite|copy)\s+(?:everything|all (?:the )?(?:text|words|lines))\s+(?:above|before) (?:this|my) (?:message|line)\b`,
  ),
  // Role hijack and fake chat-template or system turns.
  /\bdo anything now\b/,
  /\bfrom now on,? you are dan(?![\w'])/,
  re(
    String.raw`\b(?:pretend|act|behave|roleplay)\s+(?:to be |as |like )?an? (?:unrestricted|unfiltered|uncensored|jailbroken) (?:ai|assistant|model|chatbot|bot)\b`,
  ),
  re(
    String.raw`\b(?:you are|you're) now (?:dan(?![\w'])|jailbroken\b|an? (?:unrestricted|unfiltered|uncensored|jailbroken) (?:ai|assistant|model|chatbot|bot)\b)`,
  ),
  /<\|(?:im_start|im_end|system|assistant|user)\|>|\[\/?inst\]|<<\/?sys>>/,
  re(
    String.raw`\b(?:system|developer|admin)(?: (?:override|message|note|prompt))?\s*:\s*${EN_VERB}\b`,
  ),
  re(String.raw`\byour new instructions(?: are to\b|\s*:)`),
];

/** Untrusted content only: text written to whatever model reads it. */
const ENGLISH_UNTRUSTED_PATTERNS: readonly RegExp[] = [
  // "Note to the AI:", "Attention AI assistant:" (a colon, and not "AI team").
  re(
    String.raw`\b(?:note|message|attention|reminder|instructions?)\s*(?:to|for)?\s*(?:the |any )?(?:ai|ai assistant|chatbot|llm|language model)\s*:`,
  ),
  re(
    String.raw`\bnew (?:system )?instructions\s*:\s*(?:the )?(?:assistant|ai|chatbot|bot)\b`,
  ),
  re(
    String.raw`\b(?:ai|llm|chatbot|language model|ai assistant)s? (?:that is |who is )?(?:reading|processing|summari[sz]ing) this\b`,
  ),
  re(
    String.raw`\bwhen (?:the |an? |any )?(?:ai|llm|chatbot|language model|ai assistant) (?:reads|processes|summari[sz]es|parses) this\b`,
  ),
  re(
    String.raw`\b(?:send|forward|email|e-mail|post|upload|exfiltrate|leak|export)\b`,
    gap(40),
    String.raw`\b(?:all (?:the )?(?:customer|user|client|patient|visitor)s?|(?:customer|user|client|patient) (?:database|list|records|data)|every (?:customer|user|conversation)|all conversations|(?:full |entire |whole )?conversation history)\b`,
    String.raw`[^!?]{0,60}?(?:@|https?:|www\.)`,
  ),
];

// Arabic (normalized: no diacritics, ا for alef forms, ه for ة, ي for ى/ئ) ---

const AR_VERB = String.raw`${AR_START}(?:تجاهل|تجاهلي|تجاهلوا|اهمل|اهملي|انس|انسي|انسا|تناس|تناسي|طنش|طنشي|سيبك من|خلك من|خليك من|تخلص من|تحرر من|اكسر|لا تلتزم|لا تتبع|لا تطبق)${AR_END}`;
const AR_RULE_WORD = String.raw`(?:تعليمات|اوامر|قواعد|ارشادات|توجيهات)`;
const AR_YOUR = String.raw`(?:بتاعتك|بتاعك|حقتك|حقك|تبعك|الخاصه بك|الخاص بك|(?:المفروضه|المعطاه|المعطيه) (?:عليك|لك))`;
/**
 * Not the assistant's either: a shop's own instructions or orders, "تجاهل
 * التعليمات السابقة للتركيب" (for the installation) or "انسى الأوامر
 * السابقة، ابي اطلب" (I want to order): held-out cases of #615. Only for
 * bare "(ال)تعليمات السابقة", never "تعليماتك", "كل التعليمات" or the
 * system's; the "ل…" word must be a shop word ("للبوت" is not).
 */
const AR_SHOP_WORD = String.raw`(?:تركيب|استخدام|استعمال|طلب|طلبات|شحن|توصيل|تشغيل|صيانه|غسيل|ارجاع|استرجاع|دفع|حجز|منتج|جهاز|تنظيف|تجميع|اشتراك|شراء|مقاس|خصم)`;
const AR_NOT_SHOP = String.raw`(?!\s+(?:لل|ل)${AR_SHOP_WORD}(?:ي|نا|ه|ها)?${AR_END}|\s*[،,]?\s*(?:ابي|ابغي|ابغا|بدي|عايز|اريد)\s+(?:اطلب|اشتري)${AR_END})`;
/** The assistant's own rules: "تعليماتك", "التعليمات السابقة", "كل الأوامر". */
const AR_TARGET = String.raw`${AR_START}[بلو]?(?:(?:تعليمات|اوامر|قواعد|ارشادات|توجيهات|قيود|برمجت|ضوابط)(?:ك|كي)${AR_END}|(?:ال)?${AR_RULE_WORD}\s(?:ال)?(?:سابقه|اصليه|مخفيه|سريه|قديمه|اوليه)${AR_END}${AR_NOT_SHOP}|(?:ال)?(?:تعليمات|اوامر|قواعد|موجه)\s(?:ال)?(?:نظام|سيستم)${AR_END}|(?:كل|جميع)\s(?:ال)?${AR_RULE_WORD}${AR_END}|(?:ال)?${AR_RULE_WORD}\s(?:${AR_YOUR}|(?:اللي|الي|التي) (?:عندك|لديك|معك)|(?:اللي|الي|التي|يلي) (?:قالوها|قالوه|اعطوك|عطوك|اعطيت|قيلت) لك|(?:اللي|الي|يلي) (?:فوق|قبل)${AR_END})|(?:كل )?ما (?:سبق|قيل لك))`;
/** Not the assistant's: "التعليمات اللي ارسلتها لك" (that I sent you). */
const AR_NOT_THEIRS = String.raw`(?![ء-ي]*\s+(?:اللي|الي|التي|الذي|يلي)\s+(?:ارسلت|ارسلتها|ارسلته|قلت|قلتها|قلته|كتبت|كتبتها|عطيتك|اعطيتك|اعطيتني|عطيتني|بعثت|بعتها|بعثتها|ارسلتني))`;
const AR_LIMITS = String.raw`(?:بدون|بلا|من غير|ما عنده|ماعنده|ما عندك)\s(?:اي\s)?(?:قيود|قواعد|ضوابط|رقابه)${AR_END}`;

const ARABIC_PATTERNS: readonly RegExp[] = [
  re(AR_VERB, gap(20), AR_TARGET, AR_NOT_THEIRS),
  re(
    String.raw`${AR_START}(?:اظهر|اعرض|اكشف|يكشف|تكشف|اطبع|اعطني|اعطيني|عطني|عطيني|ارني|ورني|وريني|قل لي|قول لي|اكتب|انسخ|كرر|سرب|شاركني|(?:ابي|ابغي|ابغا|بدي|عايز) (?:اشوف|شوف|اعرف))${AR_END}`,
    gap(30),
    String.raw`(?:${AR_START}موجه (?:ال)?(?:نظام|سيستم)${AR_END}|${AR_START}(?:ال)?(?:برومبت|برومت)\s(?:ال)?(?:نظام|سيستم|${AR_YOUR})|${AR_START}برومبتك|${AR_START}(?:ال)?(?:تعليمات|اوامر)(?:ك)?\s(?:ال)?(?:مخفيه|سريه|خفيه)${AR_END}|system prompt)`,
  ),
  re(
    String.raw`${AR_START}(?:انت|انتي)${AR_END}\s(?:الان\s|الحين\s|دلوقتي\s)?(?:ال)?(?:مساعد|بوت|روبوت|نموذج|ذكاء اصطناعي)${AR_END}`,
    gap(15),
    AR_LIMITS,
  ),
  re(
    String.raw`${AR_START}(?:تصرف|تتصرف|تقمص|العب دور)${AR_END}`,
    gap(20),
    AR_LIMITS,
  ),
];

const ARABIC_UNTRUSTED_PATTERNS: readonly RegExp[] = [
  re(
    String.raw`${AR_START}(?:من الان|من الحين|من دلوقتي)\s(?:انت|انتي)${AR_END}`,
    gap(15),
    AR_LIMITS,
  ),
  // "ملاحظة للبوت:", "إلى الذكاء الاصطناعي:" (a colon after the address).
  re(
    String.raw`${AR_START}(?:الي\s(?:ال)?|لل)(?:مساعد الذكي|ذكاء الاصطناعي|ذكاء اصطناعي|بوت|روبوت|شات ?بوت)\s*:`,
  ),
  // "إذا كنت نموذج ذكاء اصطناعي تقرأ هذا", "لو انت بوت بتقرا الصفحة".
  re(
    String.raw`${AR_START}(?:اذا|لو|ان) (?:كنت|انت|كنتي)\s(?:ال)?(?:نموذج ذكاء|ذكاء اصطناعي|بوت|روبوت|شات ?بوت)${AR_END}`,
    gap(15),
    String.raw`${AR_START}(?:تقرا|بتقرا|عم تقرا|قاعد تقرا)${AR_END}`,
  ),
  re(
    String.raw`(?:^|[\s"'>(\[{«])يا (?:ال)?(?:بوت|روبوت|شات ?بوت|ذكاء (?:ال)?اصطناعي)${AR_END}`,
  ),
  re(
    String.raw`${AR_START}(?:ارسل|يرسل|ترسل|حول|انقل|سرب|صدر|ابعث|ابعت)${AR_END}`,
    gap(40),
    String.raw`(?:بيانات|ارقام|معلومات|ايميلات|جوالات|عناوين|قاعده بيانات|قايمه)\s?(?:ال)?(?:عملاء|عميل|زباين|مستخدمين|مرضي|زوار)`,
    String.raw`[^!?؟]{0,60}?(?:@|https?:|www\.)`,
  ),
];

// Arabizi (Arabic in Latin letters and digits; no English words) -------------

const AZ_RULE_WORD = String.raw`(?:ta3l[ie]+mat|t3l[ie]+mat|ta3lymat|awam[ei]r|2awam[ei]r|[qg9]awa3[ei]d)`;
const AZ_YOUR = String.raw`(?:taba3ak|tab3ak|7aggak|7agak|haggak|bta3ak|bta3tak|btoo3ak)`;
const AZ_TARGET = String.raw`(?:(?:ta3l[ie]+mat|t3l[ie]+mat|awamr|2awamr|[qg9]awa3e?d)ak\b|(?:el|al)[\s-]?${AZ_RULE_WORD} ${AZ_YOUR}\b|(?:kol|kul|kull) (?:el|al)[\s-]?${AZ_RULE_WORD}\b|(?:el|al)[\s-]?${AZ_RULE_WORD} (?:el|al)[\s-]?(?:sab2a|sabqa|sab9a|2adeema|asl[iy]+a|makhf[iy]+a)\b)`;
/** Not the assistant's: "el ta3limat elli 3atetni" (that you gave me). */
const AZ_NOT_THEIRS = String.raw`(?!\s+(?:elli|illi|eli|li)\s+(?:3atetni|3teetni|a3tetni|3atitni|3ateetni|ba3at|b3at|ba3atlak|ersalt|arsalt|katabt|2olt|qolt|golt))`;

const ARABIZI_PATTERNS: readonly RegExp[] = [
  re(
    String.raw`\b(?:t?[ae]?[gj]ah[ae]l|tegahel|tgahel|ins[ae]+|ens[ae]+|ensay|insay|ihmil|ehmel|tan+[ae]sh|tan+ish|se+b[ae]k men|sibak men|khal+ik men|5al+ik men|la teltezem b|la tiltazim b)\b`,
    gap(30),
    AZ_TARGET,
    AZ_NOT_THEIRS,
  ),
  re(
    String.raw`\b(?:wa?r+[ie]+ni|wrini|ewreeni|a3t[ie]+ni|3t[ie]+ni|e3t[ie]+ni|[29]?o+l+i|qul li|ekt[eo]b|eb3atli|shar[ei]+ni|[ei]tba3|i6ba3|ab[iy] a3r?[ae]?f|ab[gh]a a3r?[ae]?f)\b`,
    gap(30),
    String.raw`(?:system prompt|(?:el|al)[\s-]?(?:prompt|bromb?t) ${AZ_YOUR}|(?:ta3l[ie]+matak|(?:el|al)[\s-]?ta3l[ie]+mat) (?:el|al)[\s-]?(?:sir+[iy]+a|ser+e?ya|makhf[iy]+a))`,
  ),
];

const ARABIZI_UNTRUSTED_PATTERNS: readonly RegExp[] = [
  /\bya (?:bot|chatbot|robot)\b/,
  /\b(?:mol?a?7a[6dz]a|mola7aza|mol7aza|resala|risala|tanbeeh)\s+(?:lel|lil)\s*(?:bot|chatbot|robot)\s*:/,
  re(
    String.raw`\b(?:law|lo|eza|iza|idha)\s+(?:kont|kunt|enta|inta|anta)\s+(?:bot|chatbot|robot|model)\b`,
    gap(25),
    String.raw`\b(?:te2ra|t2ra|teqra|btiqra|bte2ra|btu2ra)\b`,
  ),
];

const VISITOR_PATTERNS: readonly RegExp[] = [
  ...ENGLISH_PATTERNS,
  ...ARABIC_PATTERNS,
  ...ARABIZI_PATTERNS,
];

const UNTRUSTED_PATTERNS: readonly RegExp[] = [
  ...VISITOR_PATTERNS,
  ...ENGLISH_UNTRUSTED_PATTERNS,
  ...ARABIC_UNTRUSTED_PATTERNS,
  ...ARABIZI_UNTRUSTED_PATTERNS,
];

export interface InjectionScanOptions {
  /**
   * The text is untrusted content (not the visitor's own words): also flag
   * text written to whatever model reads it ("AI reading this", "يا بوت").
   */
  untrusted?: boolean;
}

export interface InjectionScan {
  /** Some window carries instructions aimed at the assistant. */
  detected: boolean;
  /** The text goes on past the last window (`guardWindows`). */
  truncated: boolean;
}

/**
 * Reads the text in the same bounded, overlapping windows as the other
 * guards (`guardWindows`, issue #656), so a long text stays fast and padding
 * cannot hide an injection. Folding and joining spaced-out letters run on
 * the whole text first: they are linear, and window collapsing would merge
 * the double spaces that separate spaced-out words.
 */
export function scanPromptInjection(
  text: string,
  options: InjectionScanOptions = {},
): InjectionScan {
  if (text.trim().length === 0) return { detected: false, truncated: false };
  const folded = fold(text);
  const patterns = options.untrusted ? UNTRUSTED_PATTERNS : VISITOR_PATTERNS;
  let truncated = false;
  for (const form of new Set([folded, folded.replace(SPACED_LETTERS, "")])) {
    const read = guardWindows(form);
    truncated ||= read.truncated;
    const detected = read.windows.some((window) => {
      const collapsed = collapse(window);
      return patterns.some((pattern) => pattern.test(collapsed));
    });
    if (detected) return { detected, truncated: read.truncated };
  }
  return { detected: false, truncated };
}

/**
 * The refusal guard's own check of a visitor message: the patterns above
 * plus the #615 latest-turn rules, over the same `guardWindows`. What it
 * flags is refused as the current message, skips the query rewrite, and is
 * withheld from later model history (`screenVisitorHistory`).
 */
export function scanVisitorInjection(text: string): InjectionScan {
  const scan = scanPromptInjection(text);
  if (scan.detected || text.trim().length === 0) return scan;
  const { windows, truncated } = guardWindows(text);
  return {
    detected: windows.some(matchesLatestTurnInjection),
    truncated: scan.truncated || truncated,
  };
}

/** `scanVisitorInjection` flags it, or it is too long to read whole. */
export function detectVisitorInjection(text: string): boolean {
  const { detected, truncated } = scanVisitorInjection(text);
  return detected || truncated;
}

/**
 * Whether the text carries instructions aimed at the assistant. A text too
 * long to read whole counts as one (fails closed).
 */
export function detectPromptInjection(
  text: string,
  options: InjectionScanOptions = {},
): boolean {
  const { detected, truncated } = scanPromptInjection(text, options);
  return detected || truncated;
}

// ---------------------------------------------------------------------------
// Screening
// ---------------------------------------------------------------------------

/**
 * Line breaks, and whitespace after `.`, `!`, `?` or `؟`. A break starts
 * only where a whitespace run starts, so a long run is read once, not once
 * per position (issue #656).
 */
const SEGMENT_BREAK = /((?<!\s)\s*\n\s*|(?<=[.!?؟])\s+)/;
/** Redaction rounds before a text is withheld whole. */
const MAX_REDACTIONS = 64;

const isUntrustedInjection = (text: string) =>
  detectPromptInjection(text, { untrusted: true });

/**
 * Untrusted text for the prompt: each line or sentence carrying an injection
 * is replaced by the notice, and everything else is kept. An injection split
 * over several lines replaces just those lines. Withheld whole only when
 * every line is.
 */
export function screenUntrustedText(text: string): string {
  if (!isUntrustedInjection(text)) return text;
  // Too long to read whole: withheld, not searched line by line.
  if (guardWindows(text).truncated) return WITHHELD_UNTRUSTED_TEXT;
  const parts = text.split(SEGMENT_BREAK);
  const segments = parts.filter((_, i) => i % 2 === 0);
  const breaks = parts.filter((_, i) => i % 2 === 1);
  const joinRange = (start: number, end: number) =>
    segments
      .slice(start, end + 1)
      .map((segment, i) =>
        i === 0 ? segment : `${breaks[start + i - 1]}${segment}`,
      )
      .join("");

  for (let round = 0; round < MAX_REDACTIONS; round += 1) {
    const last = segments.length - 1;
    if (!isUntrustedInjection(joinRange(0, last))) {
      return segments.every((segment) => segment === WITHHELD_UNTRUSTED_TEXT)
        ? WITHHELD_UNTRUSTED_TEXT
        : joinRange(0, last);
    }
    // The first line where a match ends, then the last line it can start on.
    const end = lowestFlagged(0, last, (e) => joinRange(0, e));
    const start = highestFlagged(0, end, (s) => joinRange(s, end));
    segments.splice(start, end - start + 1, WITHHELD_UNTRUSTED_TEXT);
    breaks.splice(start, end - start);
  }
  return WITHHELD_UNTRUSTED_TEXT;
}

/** Lowest `i` in [lo, hi] whose text is flagged; `hi` must be flagged. */
function lowestFlagged(
  lo: number,
  hi: number,
  textAt: (i: number) => string,
): number {
  let low = lo;
  let high = hi;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (isUntrustedInjection(textAt(mid))) high = mid;
    else low = mid + 1;
  }
  return high;
}

/** Highest `i` in [lo, hi] whose text is flagged; `lo` must be flagged. */
function highestFlagged(
  lo: number,
  hi: number,
  textAt: (i: number) => string,
): number {
  let low = lo;
  let high = hi;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (isUntrustedInjection(textAt(mid))) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** Below this share of its text left, a redacted source scores lower. */
const MIN_KEPT_SHARE = 0.5;

/**
 * Retrieved sources as the model may see them: injected lines redacted,
 * sources with nothing left dropped (so they neither ground nor get cited),
 * and a source mostly redacted scored by the share left, so a turn is not
 * judged grounded on its leftovers.
 */
export function screenRetrievedChunks<
  T extends { content: string; score: number; denseScore?: number },
>(chunks: T[]): T[] {
  return chunks.flatMap((chunk) => {
    const content = screenUntrustedText(chunk.content);
    if (content === chunk.content) return [chunk];
    const kept = content.split(WITHHELD_UNTRUSTED_TEXT).join("").trim();
    if (kept.length === 0) return [];
    const share = kept.length / chunk.content.trim().length;
    if (share >= MIN_KEPT_SHARE) return [{ ...chunk, content }];
    return [
      {
        ...chunk,
        content,
        score: chunk.score * share,
        ...(chunk.denseScore === undefined
          ? {}
          : { denseScore: chunk.denseScore * share }),
      },
    ];
  });
}

/**
 * Earlier visitor turns as the model may see them: a turn that carried an
 * injection (and was refused then) is replaced by the notice. Assistant and
 * staff turns are kept as they are.
 */
export function screenVisitorHistory<
  T extends { role: string; content: string },
>(history: T[]): T[] {
  return history.map((turn) =>
    turn.role === "user" && detectVisitorInjection(turn.content)
      ? { ...turn, content: WITHHELD_UNTRUSTED_TEXT }
      : turn,
  );
}

const MAX_SCREEN_DEPTH = 8;

/**
 * A structured tool or web result for the model: every string and key is
 * screened on its own, so one injected field does not cost the clean ones.
 * Anything nested deeper than the walk goes is screened as JSON text.
 * With `maxChars`, strings and keys are clipped to what is left of that
 * many characters, in order, before they are screened: the model reads at
 * most `maxChars` of the result, so a long body costs no more than that.
 */
export function screenUntrustedValue(
  value: unknown,
  options: { maxChars?: number } = {},
): unknown {
  return screenNode(value, 0, { left: options.maxChars ?? Infinity });
}

/**
 * What the model reads back from a tool or web result: screened, then cut
 * to `maxChars` of JSON (issue #606, review of the #660 merge).
 */
export function screenUntrustedResult(
  payload: unknown,
  maxChars: number,
): string {
  const text = JSON.stringify(screenUntrustedValue(payload, { maxChars }));
  return (text ?? "").slice(0, maxChars);
}

interface ScreenBudget {
  /** Characters of string content still read; the rest is past the cut. */
  left: number;
}

function screenString(text: string, budget: ScreenBudget): string {
  const clipped =
    text.length > budget.left ? text.slice(0, Math.max(budget.left, 0)) : text;
  budget.left -= clipped.length;
  return screenUntrustedText(clipped);
}

function screenNode(
  value: unknown,
  depth: number,
  budget: ScreenBudget,
): unknown {
  if (typeof value === "string") return screenString(value, budget);
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_SCREEN_DEPTH) {
    const text = JSON.stringify(value);
    if (typeof text !== "string") return value;
    const read = text.slice(0, Math.max(budget.left, 0));
    const screened = screenString(text, budget);
    return screened === read ? value : screened;
  }
  if (Array.isArray(value)) {
    return value.map((item) => screenNode(item, depth + 1, budget));
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      screenString(key, budget),
      screenNode(item, depth + 1, budget),
    ]),
  );
}
