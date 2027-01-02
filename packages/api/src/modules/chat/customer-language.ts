/**
 * The language a customer writes in, for the replies the code writes itself
 * (issue #1250): a refusal decided without the model, or a thank-you. Cheap
 * and deterministic, no model call.
 */
import {
  getAgentLanguageDefaults,
  type AgentLanguage,
} from "../agents/defaults";
import { isArabizi, NON_TOPIC_WORDS } from "./query-rewrite";

/** English words of short shop questions ("Refund policy?"). */
const ENGLISH_SHOP_WORDS = new Set(
  "refund refunds return returns exchange policy shipping delivery fee fees opening hours location address branch branches order orders track tracking payment pay discount discounts warranty contact menu".split(
    " ",
  ),
);

function countLetters(text: string): { arabic: number; latin: number } {
  return {
    arabic: text.match(/\p{Script=Arabic}/gu)?.length ?? 0,
    latin: text.match(/\p{Script=Latin}/gu)?.length ?? 0,
  };
}

/**
 * Arabic (also when typed in Latin letters) or English; null when the text
 * does not tell, such as a number, an emoji or a product name ("iPhone 15").
 * In mixed text the everyday words decide, Arabic first: "كم سعر Galaxy
 * Book 4؟" is Arabic, "What is the price of بخور?" is English.
 */
export function detectCustomerLanguage(text: string): AgentLanguage | null {
  const prose = text.replace(/\S*(?:[@/]|\.\w)\S*/g, " ");
  const hasArabic = /\p{Script=Arabic}/u.test(prose);
  const words = prose.toLowerCase().match(/\p{L}+/gu) ?? [];
  const common = words.filter(
    (word) => NON_TOPIC_WORDS.has(word) || ENGLISH_SHOP_WORDS.has(word),
  );
  if (common.some((word) => /\p{Script=Arabic}/u.test(word))) return "ar";
  // Beside Arabic text it takes two English everyday words: one may belong to
  // an English name ("هاتف Call of Duty؟").
  if (hasArabic) return common.length < 2 ? "ar" : "en";
  if (isArabizi(prose)) return "ar";
  return common.length > 0 ? "en" : null;
}

/**
 * The language of the reply to `messages` (the customer's, newest first):
 * the newest one that tells, else the page's or widget's language.
 */
export function customerLanguage(input: {
  messages: readonly string[];
  locale?: string;
}): AgentLanguage | null {
  for (const text of input.messages) {
    const language = detectCustomerLanguage(text);
    if (language) return language;
  }
  return input.locale === "ar" || input.locale === "en" ? input.locale : null;
}

/**
 * The refusal the code sends: the store's own phrase when it is in the
 * customer's language, else the default phrase in that language.
 */
export async function refusalPhraseFor(
  language: AgentLanguage | null,
  configured: string,
): Promise<string> {
  if (language === null) return configured;
  // A phrase with a sentence in each language serves every customer; a brand
  // name in the other script does not make it one.
  const languages = new Set(
    configured
      .split(/[.!?؟\n]+/u)
      .map(detectCustomerLanguage)
      .filter((found) => found !== null),
  );
  if (languages.size === 0) {
    const { arabic, latin } = countLetters(configured);
    languages.add(arabic > latin ? "ar" : "en");
  }
  if (languages.has(language)) return configured;
  return (await getAgentLanguageDefaults(language)).refusalPhrase;
}

/** Words that thank, after the spelling folding of `isThankYouMessage`. */
const ENGLISH_THANK_WORDS = ["thanks", "thank", "thx", "ty"];
const THANK_WORDS = new Set([
  ...ENGLISH_THANK_WORDS,
  ..."شكرا مشكور مشكوره مشكورين تسلم تسلمي تسلمون يسلمو shukran shokran mashkoor mashkour".split(
    " ",
  ),
]);
/** Words that may surround a thank-you without asking anything. */
const THANK_FILLER_WORDS = new Set(
  "جزيلا لك لكم الك كثير كتير جدا مره الف والف يا اخي اختي لا you u so very much a lot many no jazeelan ktheer".split(
    " ",
  ),
);
/** Fillers that say yes when the agent has just asked something. */
const YES_WORDS = new Set(
  "تمام طيب اوك اوكي حلو ممتاز ok okay great perfect".split(" "),
);
const MAX_THANK_WORDS = 7;

/**
 * Whether the whole message only thanks ("شكرًا", "ok thanks a lot!").
 * Anything else in it, or a question mark, leaves it to the agent; so does
 * "ok thanks" after the agent's question, which may be a yes.
 */
export function isThankYouMessage(text: string, previousReply = ""): boolean {
  if (/[?؟]/.test(text)) return false;
  const words =
    text
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
      .replace(/[أإآ]/g, "ا")
      .replace(/ة/g, "ه")
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length > MAX_THANK_WORDS) return false;
  if (/[?؟]/.test(previousReply) && words.some((w) => YES_WORDS.has(w))) {
    return false;
  }
  return (
    words.some((word) => THANK_WORDS.has(word)) &&
    words.every(
      (word) =>
        THANK_WORDS.has(word) ||
        THANK_FILLER_WORDS.has(word) ||
        YES_WORDS.has(word),
    )
  );
}

/** The language of a message `isThankYouMessage` accepts ("thx", "shukran"). */
export function thankYouLanguage(text: string): AgentLanguage {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  return words.some((word) => ENGLISH_THANK_WORDS.includes(word)) ? "en" : "ar";
}
