/**
 * The language a customer writes in, for the replies the code writes itself
 * (issue #1250). Cheap and deterministic, no model call.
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
  const { arabic, latin } = countLetters(prose);
  const words = prose.toLowerCase().match(/\p{L}+/gu) ?? [];
  const common = words.filter((word) => NON_TOPIC_WORDS.has(word));
  if (common.some((word) => /\p{Script=Arabic}/u.test(word))) return "ar";
  // Two English everyday words outweigh a long Arabic product name; one may
  // belong to an English name ("متوفر Call of Duty؟").
  if (arabic > 0 && arabic >= latin && common.length < 2) return "ar";
  if (isArabizi(prose)) return "ar";
  if (common.length > 0 || words.some((w) => ENGLISH_SHOP_WORDS.has(w))) {
    return "en";
  }
  return arabic > 0 ? "ar" : null;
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
