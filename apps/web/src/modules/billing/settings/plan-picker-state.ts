import {
  SubscriptionStatus,
  findPlanByVariantId,
  isSubscriptionActive,
} from "@workspace/billing";

import type { BillingPlan } from "@workspace/billing";

interface Period {
  readonly status: SubscriptionStatus;
  readonly store: string;
  readonly variantId: string;
  readonly periodStartsAt: Date | string;
  readonly periodEndsAt: Date | string;
}

interface RankedPlan {
  readonly id: BillingPlan;
  /** Monthly price before VAT: the rank of the plan. */
  readonly monthly: number;
}

/** What the Billing page offers: every plan, upgrades only, or nothing. */
export type PlanPickerState =
  | { readonly kind: "choose" }
  | { readonly kind: "upgrade"; readonly currentPlanId: BillingPlan }
  | { readonly kind: "hidden" };

/**
 * Picks the plan picker's mode from the workspace's periods (#95).
 * - A live period (`isSubscriptionActive`: Moyasar rows count only inside
 *   their dates, so ended or superseded rows that still read `active` do
 *   not) offers upgrades from the highest-ranked live plan. A live plan
 *   the pricing list does not know hides the picker.
 * - Otherwise a `past_due` period hides it: the renewal notice is the way
 *   back, and checkout would sell a second period.
 * - Otherwise every plan is offered.
 */
export const getPlanPickerState = (
  periods: readonly Period[],
  plans: readonly RankedPlan[],
): PlanPickerState => {
  const live = periods.filter((period) => isSubscriptionActive(period));
  if (live.length) {
    const ranked = live.map((period) => {
      const id = findPlanByVariantId(period.variantId).plan?.id;
      return plans.find((plan) => plan.id === id);
    });
    if (ranked.some((plan) => !plan)) {
      return { kind: "hidden" };
    }
    const top = ranked.reduce((best, plan) =>
      plan && best && plan.monthly > best.monthly ? plan : best,
    );
    return top
      ? { kind: "upgrade", currentPlanId: top.id }
      : { kind: "hidden" };
  }
  if (periods.some((period) => period.status === SubscriptionStatus.PAST_DUE)) {
    return { kind: "hidden" };
  }
  return { kind: "choose" };
};
