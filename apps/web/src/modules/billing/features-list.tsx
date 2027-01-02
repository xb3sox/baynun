import { findPlanById } from "@workspace/billing";
import { isKey, useTranslation } from "@workspace/i18n";
import { Icons } from "@workspace/ui-web/icons";

import { getShownFeatures } from "~/modules/billing/pricing/plans";

import type { BillingPlan } from "@workspace/billing";
import type { ReactNode } from "react";

/** "HUMAN_HANDOFF" to the key of its text, "feature.humanHandoff". */
export const featureKeyOf = (feature: string) =>
  `feature.${feature
    .toLowerCase()
    .replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())}`;

export const FeaturesList = ({ planId }: { planId: BillingPlan }) => {
  const { t, i18n } = useTranslation("billing");

  const plan = findPlanById(planId);

  if (!plan) {
    return null;
  }

  return (
    <ul className="grid gap-x-10 gap-y-2 text-sm sm:grid-cols-2">
      {getShownFeatures(plan.features).map((feature) => {
        const featureKey = featureKeyOf(feature);
        return (
          <CheckItem key={feature}>
            {isKey(featureKey, i18n, "billing") ? t(featureKey) : featureKey}
          </CheckItem>
        );
      })}
    </ul>
  );
};

/** One thing a plan includes. */
export const CheckItem = ({ children }: { readonly children: ReactNode }) => (
  <li className="flex items-start gap-2">
    <Icons.Check
      aria-hidden
      className="text-muted-foreground mt-0.5 size-4 shrink-0"
    />
    <span className="min-w-0">{children}</span>
  </li>
);
