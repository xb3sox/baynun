/**
 * Deterministic clarifying question (issue #926). A live run showed the
 * model ignores the "ask which one" rule on underspecified messages: it
 * refuses when nothing is retrieved and answers one option when several
 * fit. So when a first message names only a generic topic ("كم السعر؟",
 * "wsh el dawam?", "what are your prices?") and the knowledge base holds
 * that topic for two or more services, the server asks which one is meant,
 * naming them by their section headings. The reply states no fact: only
 * short, screened headings the knowledge base already shows.
 */
import { isUnderspecifiedMessage } from "./clarify";
import { screenRetrievedChunks } from "./injection-guard";
import { detectRewriteReasons } from "./query-rewrite";
import { removeUnlistedContacts } from "./reply-guard";

import type { VectorSearchResult } from "../core/contracts";

/** Most options a question names. */
export const MAX_CLARIFY_OPTIONS = 3;

interface TopicFamily {
  /** Words (after `normalizeTopicText`) that put a message in this topic. */
  triggers: readonly string[];
  /** Two-word phrases that do so ahead of any other topic's words. */
  phrases?: readonly string[];
  /** Words a section heading about this topic contains: strict. */
  headingMarkers: readonly string[];
  /**
   * Words a section's opening clause about this topic contains: looser,
   * used only when the message's own search found no grounded answer.
   */
  openingMarkers: readonly string[];
  /** Searched when the message's own search found too few candidates. */
  query: string;
}

const words = (...lines: string[]): string[] =>
  lines.join(" ").split(/\s+/).filter(Boolean);

/**
 * Generic topics an underspecified message can name (see `clarify.ts`),
 * the more specific first: "كم رسوم التوصيل؟" is about delivery, not price,
 * and a section belongs to the first topic its heading names.
 */
const TOPIC_FAMILIES: readonly TopicFamily[] = [
  {
    // "مواعيد العمل" is working hours (Gulf usage), not an appointment.
    phrases: ["مواعيد العمل", "ساعات العمل", "اوقات العمل"],
    triggers: words(
      "اوقات وقت الدوام دوام تفتحون تسكرون",
      "dawam el-dawam hours opening",
    ),
    headingMarkers: words("اوقات الدوام دوام", "hours opening"),
    openingMarkers: words(
      "اوقات الدوام دوام نستقبل يفتح متاحه",
      "hours opening",
    ),
    query: "أوقات العمل الدوام opening hours",
  },
  {
    triggers: words(
      "احجز حجز الحجز موعد المواعيد مواعيد",
      "a7jz ahjz 7jz maw3d book booking appointment reservation",
    ),
    headingMarkers: words(
      "حجز الحجز موعد مواعيد المواعيد",
      "booking appointment appointments reservation reservations",
    ),
    openingMarkers: words(
      "حجز موعد المواعيد",
      "book booking appointment reservation reserve",
    ),
    query: "حجز موعد حجز طاولة booking reservation",
  },
  {
    triggers: words(
      "التوصيل توصيل توصلون الشحن شحن",
      "tawseel tawsil shahn delivery shipping",
    ),
    headingMarkers: words("توصيل التوصيل شحن الشحن", "delivery shipping"),
    openingMarkers: words(
      "توصيل التوصيل نوصل شحن الشحن",
      "delivery shipping deliver",
    ),
    query: "التوصيل الشحن delivery shipping",
  },
  {
    triggers: words(
      "موقعكم مكانكم الموقع العنوان عنوانكم موقف مواقف",
      "mawgif mawqif makan makankom location address parking",
    ),
    headingMarkers: words(
      "موقع الموقع العنوان موقف مواقف",
      "location address parking",
    ),
    openingMarkers: words(
      "موقع الموقع العنوان موقف مواقف",
      "location address parking",
    ),
    query: "الموقع العنوان مواقف السيارات location parking",
  },
  {
    triggers: words(
      "سعر السعر الاسعار اسعار تكلفه التكلفه رسوم الرسوم بكم",
      "si3r s3r as3ar price prices cost fee fees",
    ),
    headingMarkers: words(
      "سعر اسعار الاسعار تكلفه رسوم قائمه",
      "price prices pricing cost costs fees menu",
    ),
    openingMarkers: words(
      "سعر اسعار الاسعار تكلفه رسوم قائمه",
      "price prices pricing cost costs fees menu",
    ),
    query: "الأسعار قائمة الأسعار prices price list",
  },
];

/** Spelling variants folded (as `clarify.ts` does), lower-cased. */
function normalizeTopicText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .toLowerCase();
}

function tokens(text: string): string[] {
  return normalizeTopicText(text)
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** The word, or it without a leading "و" (and) or the article. */
function variants(word: string): string[] {
  return [word, word.replace(/^و/, ""), word.replace(/^(?:و?ال|لل|بال)/, "")];
}

function hasPhrase(text: string, family: TopicFamily): boolean {
  const folded = ` ${tokens(text).join(" ")} `;
  return (family.phrases ?? []).some((p) => folded.includes(` ${p} `));
}

/** The first topic (in `TOPIC_FAMILIES` order) a text names, if any. */
function topicOf(
  text: string,
  pick: (family: TopicFamily) => readonly string[],
): TopicFamily | null {
  const said = new Set(tokens(text).flatMap(variants));
  return (
    TOPIC_FAMILIES.find((f) => hasPhrase(text, f)) ??
    TOPIC_FAMILIES.find((f) => pick(f).some((w) => said.has(w))) ??
    null
  );
}

/** The generic topic an underspecified message names, if any. */
export function underspecifiedTopic(message: string): TopicFamily | null {
  if (!isUnderspecifiedMessage(message)) return null;
  return topicOf(message, (f) => f.triggers);
}

/** The text up to its first sentence or clause break. */
function opening(text: string): string {
  return text.split(/[:.؟?!\n،]/u)[0] ?? "";
}

/** Longest label (in characters) a question may name. */
const MAX_LABEL_LENGTH = 40;

/**
 * A heading the visitor may see as an option: short, and holding no
 * number, link, contact or instruction (the screen cuts injected text).
 * Anything else could state a fact or carry a source's injected text.
 */
export function isSafeLabel(heading: string): boolean {
  const label = heading.trim();
  if (label.length === 0 || label.length > MAX_LABEL_LENGTH) return false;
  if (/\p{Nd}|https?:|www\.|@|\.(?:com|net|org|sa)\b/iu.test(label)) {
    return false;
  }
  // The reply guard's own contact check: no link, email or phone at all.
  if (removeUnlistedContacts(label, () => false).removed.length > 0) {
    return false;
  }
  const [screened] = screenRetrievedChunks([{ content: label, score: 0 }]);
  return screened?.content === label;
}

/**
 * Distinct options for a topic, best first: each section about it (its
 * heading names this topic before any other), named by its heading. On a
 * grounded turn only headings count; otherwise a section's opening clause
 * may too. Sections without a safe heading are left out, and a heading two
 * sections share is offered once (the visitor sees no difference).
 */
export function clarifyOptions(
  chunks: VectorSearchResult[],
  family: TopicFamily,
  options: { grounded: boolean },
): string[] {
  const match = (c: VectorSearchResult): number => {
    const heading = c.heading ?? "";
    const headingTopic = topicOf(heading, (f) => f.headingMarkers);
    if (headingTopic) return headingTopic === family ? 2 : 0;
    if (options.grounded) return 0;
    return topicOf(opening(c.content), (f) => f.openingMarkers) === family
      ? 1
      : 0;
  };
  const labels: string[] = [];
  for (const { c } of chunks
    .filter((c) => isSafeLabel(c.heading ?? ""))
    .map((c) => ({ c, m: match(c) }))
    .filter(({ m }) => m > 0)
    .sort((a, b) => b.m - a.m || b.c.score - a.c.score)) {
    const label = (c.heading ?? "").trim();
    if (!labels.includes(label)) labels.push(label);
  }
  return labels.slice(0, MAX_CLARIFY_OPTIONS);
}

/** Latin-script Saudi words: a message with one is Arabizi. */
const ARABIZI_WORDS = new Set(
  words(
    "kam bkam wsh wesh esh fi fih abi abgha wain wen feen mta meta el",
    "si3r s3r as3ar dawam el-dawam a7jz ahjz 7jz maw3d tawseel tawsil",
    "shahn mawgif mawqif sayarat makan makankom",
  ),
);

/** Arabic for Arabic script or Arabizi, otherwise English. */
export function clarifyLanguage(message: string): "ar" | "en" {
  if (/[\u0600-\u06FF]/u.test(message)) return "ar";
  if (tokens(message).some((t) => ARABIZI_WORDS.has(t))) return "ar";
  return detectRewriteReasons(message).includes("arabizi") ? "ar" : "en";
}

/** One short question naming the options; it states no fact. */
export function buildClarifyQuestion(
  options: string[],
  language: "ar" | "en",
): string {
  const head = options.slice(0, -1);
  const last = options.at(-1) ?? "";
  if (language === "ar") {
    return options.length === 2
      ? `تقصد ${options[0]} ولا ${last}؟`
      : `تقصد أي واحد: ${head.join("، ")}، ولا ${last}؟`;
  }
  return options.length === 2
    ? `Do you mean ${options[0]} or ${last}?`
    : `Which one do you mean: ${head.join(", ")} or ${last}?`;
}

/**
 * The clarifying question for an underspecified first message, or null
 * (the turn goes on as before). `chunks` are the sources the message's
 * own search found. With fewer than two options and `lookUpTopic` (the
 * search did not ground the message, so the turn would be refused),
 * `searchTopic` looks the topic up once more by its own words. A grounded
 * turn pays no extra search (#617): the model answers from its sources.
 */
export async function deterministicClarify(input: {
  message: string;
  chunks: VectorSearchResult[];
  lookUpTopic: boolean;
  searchTopic: (query: string) => Promise<VectorSearchResult[]>;
}): Promise<{ question: string; options: string[] } | null> {
  const family = underspecifiedTopic(input.message);
  if (!family) return null;
  // A grounded turn (no lookup) is only overridden on clear headings.
  const grounded = !input.lookUpTopic;
  let options = clarifyOptions(input.chunks, family, { grounded });
  if (options.length < 2 && input.lookUpTopic) {
    const found = await input.searchTopic(family.query);
    options = clarifyOptions([...input.chunks, ...found], family, {
      grounded,
    });
  }
  if (options.length < 2) return null;
  return {
    question: buildClarifyQuestion(options, clarifyLanguage(input.message)),
    options,
  };
}
