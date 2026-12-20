/**
 * Deterministic clarifying question (issue #926). A live run showed the
 * model ignores the "ask which one" rule on underspecified messages: it
 * refuses when nothing is retrieved and answers one option when several
 * fit. So when a first message names only a generic topic ("كم السعر؟",
 * "wsh el dawam?", "what are your prices?") and the knowledge base holds
 * that topic for two or more services, the server asks which one is meant,
 * naming them from the sources' metadata (heading, then source name). The
 * reply states no fact: only labels the knowledge base already shows.
 */
import { isUnderspecifiedMessage } from "./clarify";
import { detectRewriteReasons } from "./query-rewrite";

import type { VectorSearchResult } from "../core/contracts";

/** Most options a question names. */
export const MAX_CLARIFY_OPTIONS = 3;

interface TopicFamily {
  /** Words (after `normalizeTopicText`) that put a message in this topic. */
  triggers: readonly string[];
  /** Words a source about this topic contains (heading or text). */
  markers: readonly string[];
  /** Searched when the message's own search found too few candidates. */
  query: string;
}

const words = (...lines: string[]): string[] =>
  lines.join(" ").split(/\s+/).filter(Boolean);

/**
 * Generic topics an underspecified message can name (see `clarify.ts`),
 * the more specific first: "كم رسوم التوصيل؟" is about delivery, not price.
 */
const TOPIC_FAMILIES: Record<string, TopicFamily> = {
  hours: {
    triggers: words(
      "اوقات وقت الدوام دوام تفتحون تسكرون",
      "dawam el-dawam hours opening open",
    ),
    markers: words(
      "اوقات الدوام دوام نستقبل يفتح متاحه الساعه",
      "hours open opening",
    ),
    query: "أوقات العمل الدوام opening hours",
  },
  booking: {
    triggers: words(
      "احجز حجز الحجز موعد المواعيد مواعيد",
      "a7jz ahjz 7jz maw3d book booking appointment reservation",
    ),
    markers: words(
      "حجز موعد المواعيد طاوله",
      "book booking appointment reservation reserve table",
    ),
    query: "حجز موعد حجز طاولة booking reservation",
  },
  delivery: {
    triggers: words(
      "التوصيل توصيل توصلون الشحن شحن",
      "tawseel tawsil shahn delivery shipping",
    ),
    markers: words("توصيل التوصيل نوصل شحن الشحن", "delivery shipping deliver"),
    query: "التوصيل الشحن delivery shipping",
  },
  location: {
    triggers: words(
      "موقعكم مكانكم الموقع العنوان عنوانكم موقف مواقف",
      "mawgif mawqif makan makankom location address parking",
    ),
    markers: words(
      "موقع الموقع العنوان حي شارع موقف مواقف",
      "location address parking street",
    ),
    query: "الموقع العنوان مواقف السيارات location parking",
  },
  price: {
    triggers: words(
      "سعر السعر الاسعار اسعار تكلفه التكلفه رسوم الرسوم بكم",
      "si3r s3r as3ar price prices cost fee fees",
    ),
    markers: words(
      "سعر اسعار الاسعار قائمه تكلفه رسوم ريال",
      "price prices menu cost fee sar",
    ),
    query: "الأسعار قائمة الأسعار prices price list",
  },
};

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

/** The generic topic an underspecified message names, if any. */
export function underspecifiedTopic(message: string): TopicFamily | null {
  if (!isUnderspecifiedMessage(message)) return null;
  const said = new Set(tokens(message).flatMap(variants));
  return (
    Object.values(TOPIC_FAMILIES).find((family) =>
      family.triggers.some((t) => said.has(t)),
    ) ?? null
  );
}

function mentions(text: string, family: TopicFamily): boolean {
  const said = new Set(tokens(text).flatMap(variants));
  return family.markers.some((m) => said.has(m));
}

/** The text up to its first sentence or clause break. */
function opening(text: string): string {
  return text.split(/[:.؟?!\n،]/u)[0] ?? "";
}

/**
 * How surely a source is about the topic: 2 when its heading says so, 1
 * when its opening clause does, 0 otherwise (a passing mention deeper in
 * the text is not enough to offer it as an option).
 */
function topicMatch(chunk: VectorSearchResult, family: TopicFamily): number {
  if (mentions(chunk.heading ?? "", family)) return 2;
  return mentions(opening(chunk.content), family) ? 1 : 0;
}

/**
 * Distinct options for a topic, best first: each source about it, named by
 * its heading (with the source's name when two sources share a heading).
 * Sources without a heading cannot be named and are left out.
 */
export function clarifyOptions(
  chunks: VectorSearchResult[],
  family: TopicFamily,
): string[] {
  const candidates = chunks
    .filter((c) => (c.heading ?? "").trim().length > 0)
    .map((c) => ({ c, match: topicMatch(c, family) }))
    .filter(({ match }) => match > 0)
    .sort((a, b) => b.match - a.match || b.c.score - a.c.score)
    .map(({ c }) => c);
  const sourcesByHeading = new Map<string, Set<string>>();
  for (const c of candidates) {
    const heading = (c.heading ?? "").trim();
    const sources = sourcesByHeading.get(heading) ?? new Set<string>();
    sources.add(c.sourceId);
    sourcesByHeading.set(heading, sources);
  }
  const labels: string[] = [];
  for (const c of candidates) {
    const heading = (c.heading ?? "").trim();
    const shared = (sourcesByHeading.get(heading)?.size ?? 0) > 1;
    const label =
      shared && c.sourceName ? `${heading} (${c.sourceName.trim()})` : heading;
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
  let options = clarifyOptions(input.chunks, family);
  if (options.length < 2 && input.lookUpTopic) {
    const found = await input.searchTopic(family.query);
    options = clarifyOptions([...input.chunks, ...found], family);
  }
  if (options.length < 2) return null;
  return {
    question: buildClarifyQuestion(options, clarifyLanguage(input.message)),
    options,
  };
}
