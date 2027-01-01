import { numberLocale } from "@workspace/i18n";
import { Icons } from "@workspace/ui-web/icons";

import { getLocale, getTranslation } from "~/lib/i18n";

import { featureKey } from "./feature-key";
import styles from "./pricing.module.css";

import type { PricingPlan } from "./plans";

interface PlanComparisonProps {
  readonly plans: readonly PricingPlan[];
  /** A billing text by its key. */
  readonly tb: (key: string) => string;
}

/** Every plan side by side: its limits and each feature (#294). */
export const PlanComparison = async ({ plans, tb }: PlanComparisonProps) => {
  const [{ t }, locale] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getLocale(),
  ]);
  const features = [...new Set(plans.flatMap((plan) => plan.features))];
  const limits = [
    { label: "conversations", of: "monthlyConversations" },
    { label: "replies", of: "monthlyAiReplies" },
    { label: "members", of: "members" },
  ] as const;

  return (
    <table className={styles.table}>
      <caption className="sr-only">
        {t("landing.pricing.compare.title")}
      </caption>
      <thead>
        <tr>
          <th scope="col">
            <span className="sr-only">
              {t("landing.pricing.compare.feature")}
            </span>
          </th>
          {plans.map((plan) => (
            <th key={plan.id} scope="col">
              {tb(plan.name)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {limits.map(({ label, of }) => (
          <tr key={label}>
            <th scope="row">{t(`landing.pricing.compare.${label}`)}</th>
            {plans.map((plan) => (
              <td key={plan.id}>
                {plan[of].toLocaleString(numberLocale(locale))}
              </td>
            ))}
          </tr>
        ))}
        {features.map((feature) => (
          <tr key={feature}>
            <th scope="row">{tb(featureKey(feature))}</th>
            {plans.map((plan) => (
              <td key={plan.id}>
                {plan.features.includes(feature) ? (
                  <>
                    <Icons.Check aria-hidden />
                    <span className="sr-only">
                      {t("landing.pricing.compare.included")}
                    </span>
                  </>
                ) : (
                  <>
                    <i aria-hidden />
                    <span className="sr-only">
                      {t("landing.pricing.compare.notIncluded")}
                    </span>
                  </>
                )}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
};
