/**
 * Season packs: ready Q&A for a busy season, added to an agent in one click.
 * The owner fills the placeholders (dates, cutoffs) first: the pack is never
 * added with a blank. It is added as one Q&A source named after the pack, so
 * every answer from it cites the pack.
 */

import { buildQaContent } from "./knowledge";

import type { AgentLanguage } from "./create-flow";

type Localized = Record<AgentLanguage, string>;

export interface PackPlaceholder {
  key: string;
  label: Localized;
  example: Localized;
}

export interface PackPair {
  question: string;
  /** `{key}` marks where a placeholder's value goes. */
  answer: string;
}

export interface SeasonPack {
  id: string;
  /** The source name, in the agent's language: what answers cite. */
  name: Localized;
  /** Names it was added under before; stored sources keep them. */
  formerNames: readonly string[];
  placeholders: readonly PackPlaceholder[];
  pairs: Record<AgentLanguage, readonly PackPair[]>;
}

/** Longest value one placeholder takes. */
export const PACK_VALUE_MAX_CHARS = 300;

export const RAMADAN_EID_PACK: SeasonPack = {
  id: "ramadan-eid",
  name: { ar: "مجموعة إجابات رمضان والعيد", en: "Ramadan and Eid pack" },
  formerNames: ["باقة رمضان والعيد"],
  placeholders: [
    {
      key: "ramadanHours",
      label: { ar: "ساعات العمل في رمضان", en: "Ramadan working hours" },
      example: {
        ar: "من 9 مساءً إلى 2 فجرًا",
        en: "9 PM to 2 AM",
      },
    },
    {
      key: "eidHoliday",
      label: { ar: "إجازة العيد", en: "Eid holiday" },
      example: {
        ar: "من 29 رمضان إلى 4 شوال",
        en: "29 Ramadan to 4 Shawwal",
      },
    },
    {
      key: "eidOrderCutoff",
      label: {
        ar: "آخر موعد للطلب ليصل قبل العيد",
        en: "Last day to order for delivery before Eid",
      },
      example: { ar: "25 رمضان", en: "25 Ramadan" },
    },
    {
      key: "returnPolicy",
      label: {
        ar: "الإرجاع والاستبدال في الموسم",
        en: "Returns and exchanges this season",
      },
      example: {
        ar: "خلال 14 يومًا من الاستلام والمنتج بحالته الأصلية",
        en: "within 14 days of delivery, unused and in its original box",
      },
    },
    {
      key: "giftWrap",
      label: { ar: "تغليف الهدايا", en: "Gift wrapping" },
      example: {
        ar: "مجاني لكل الطلبات، اختره عند الدفع",
        en: "free on every order, choose it at checkout",
      },
    },
    {
      key: "deliveryDelay",
      label: { ar: "تأخير التوصيل المتوقع", en: "Expected delivery delay" },
      example: {
        ar: "يومين إلى ثلاثة أيام إضافية",
        en: "2 to 3 extra days",
      },
    },
  ],
  pairs: {
    ar: [
      {
        question: "ما ساعات العمل في رمضان؟",
        answer: "ساعات عملنا في رمضان: {ramadanHours}.",
      },
      {
        question: "هل تعملون في العيد؟",
        answer:
          "إجازة العيد: {eidHoliday}. الطلبات التي تصل في الإجازة نجهّزها بعد عودتنا.",
      },
      {
        question: "ما آخر موعد للطلب ليصلني قبل العيد؟",
        answer:
          "ليصلك طلبك قبل العيد اطلب قبل {eidOrderCutoff}. الطلبات بعد هذا الموعد قد تصل بعد العيد.",
      },
      {
        question: "هل يمكنني إرجاع مشتريات العيد أو استبدالها؟",
        answer: "الإرجاع والاستبدال في رمضان والعيد: {returnPolicy}.",
      },
      {
        question: "هل عندكم تغليف هدايا؟",
        answer: "تغليف الهدايا: {giftWrap}.",
      },
      {
        question: "هل يتأخر التوصيل في رمضان والعيد؟",
        answer:
          "الطلب يزيد في الموسم، فتوقّع تأخيرًا في التوصيل: {deliveryDelay}.",
      },
    ],
    en: [
      {
        question: "What are your working hours during Ramadan?",
        answer: "Our working hours during Ramadan: {ramadanHours}.",
      },
      {
        question: "Are you open during Eid?",
        answer:
          "Eid holiday: {eidHoliday}. Orders placed during the holiday are prepared when we are back.",
      },
      {
        question: "What is the last day to order for delivery before Eid?",
        answer:
          "To get your order before Eid, order by {eidOrderCutoff}. Orders after that may arrive after Eid.",
      },
      {
        question: "Can I return or exchange an Eid purchase?",
        answer: "Returns and exchanges during Ramadan and Eid: {returnPolicy}.",
      },
      {
        question: "Do you offer gift wrapping?",
        answer: "Gift wrapping: {giftWrap}.",
      },
      {
        question: "Does delivery take longer during Ramadan and Eid?",
        answer:
          "Orders peak in the season, so expect a delivery delay: {deliveryDelay}.",
      },
    ],
  },
};

export type PackValues = Record<string, string>;

export type PackFill =
  | { ok: true; name: string; content: string; count: number }
  | { ok: false; reason: "missing"; missing: string[] }
  /** The filled pack is over the Q&A size limits. */
  | { ok: false; reason: "tooLong" };

/**
 * The pack is already one of the agent's sources (in either language, or
 * under a former name), so
 * coming back to the step never adds it twice.
 */
export function hasSeasonPack(
  pack: SeasonPack,
  sources: readonly { name: string; type: string }[] | undefined,
): boolean {
  const names = new Set([...Object.values(pack.name), ...pack.formerNames]);
  return (sources ?? []).some(
    (source) => source.type === "qa" && names.has(source.name),
  );
}

export function emptyPackValues(pack: SeasonPack): PackValues {
  return Object.fromEntries(pack.placeholders.map((p) => [p.key, ""]));
}

/** Placeholders still blank, in the pack's order. */
export function missingPackValues(
  pack: SeasonPack,
  values: PackValues,
): string[] {
  return pack.placeholders
    .filter((p) => !values[p.key]?.trim())
    .map((p) => p.key);
}

/** One answer with its placeholders replaced (values are taken literally). */
export function fillAnswer(
  answer: string,
  values: PackValues,
  /** What a blank shows as (the preview names the missing detail). */
  blank: (key: string) => string = (key) => `{${key}}`,
): string {
  return answer.replace(/\{(\w+)\}/g, (_token, key: string) => {
    const value = values[key]?.trim();
    return value ? value : blank(key);
  });
}

/**
 * The pack's Q&A source in the agent's language, once every placeholder is
 * filled; otherwise the blank ones.
 */
export function fillSeasonPack(
  pack: SeasonPack,
  language: AgentLanguage,
  values: PackValues,
): PackFill {
  const missing = missingPackValues(pack, values);
  if (missing.length > 0) return { ok: false, reason: "missing", missing };
  const built = buildQaContent(
    pack.pairs[language].map((pair) => ({
      question: pair.question,
      answer: fillAnswer(pair.answer, values),
    })),
  );
  if (!built.ok) return { ok: false, reason: "tooLong" };
  return {
    ok: true,
    name: pack.name[language],
    content: built.content,
    count: built.count,
  };
}
