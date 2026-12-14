import { findPlanByVariantId, findTopUpPackById } from "@workspace/billing";
import { BRAND } from "@workspace/shared/constants";

import type { BillingPlan } from "@workspace/billing";

/**
 * Line item text, Arabic and English, written onto the invoice when it is
 * issued (a snapshot: later copy changes never alter an issued invoice).
 * Plain data rather than i18n lookups so the worker's settlement path does
 * not load the UI translation runtime; a unit test keeps the plan names in
 * step with the `billing` translations.
 */
export const PLAN_NAMES = {
  free: { ar: "مجانية", en: "Free" },
  starter: { ar: "المبتدئة", en: "Starter" },
  growth: { ar: "النمو", en: "Growth" },
} as const satisfies Record<BillingPlan, { ar: string; en: string }>;

const INTERVALS = {
  day: { ar: "يومي", en: "daily" },
  week: { ar: "أسبوعي", en: "weekly" },
  month: { ar: "شهري", en: "monthly" },
  year: { ar: "سنوي", en: "yearly" },
} as const;

const isPlan = (id: string): id is BillingPlan => Object.hasOwn(PLAN_NAMES, id);
const isInterval = (id: string): id is keyof typeof INTERVALS =>
  Object.hasOwn(INTERVALS, id);

export const lineText = (
  planId: string | null,
  interval: string | null,
): { ar: string; en: string } => {
  const plan = planId && isPlan(planId) ? PLAN_NAMES[planId] : null;
  const period = interval && isInterval(interval) ? INTERVALS[interval] : null;
  const ar = plan ? `باقة ${BRAND.nameAr} ${plan.ar}` : BRAND.nameAr;
  const en = plan ? `${BRAND.name} ${plan.en} plan` : BRAND.name;
  return period
    ? {
        ar: `اشتراك ${period.ar} في ${ar}`,
        en: `${en}, ${period.en} subscription`,
      }
    : {
        ar: plan ? ar : `اشتراك ${BRAND.nameAr}`,
        en: plan ? en : `${BRAND.name} subscription`,
      };
};

/** A top-up pack (#412) buys message credits, not a plan period. */
export const TOP_UP_LINE_TEXT = {
  ar: `رصيد رسائل ${BRAND.nameAr}`,
  en: `${BRAND.name} message credits`,
} as const;

/** Line text for the purchased variant: a top-up pack or a plan variant. */
export const variantLineText = (
  variantId: string,
  interval: string | null,
): { ar: string; en: string } =>
  findTopUpPackById(variantId)
    ? TOP_UP_LINE_TEXT
    : lineText(findPlanByVariantId(variantId).plan?.id ?? null, interval);
