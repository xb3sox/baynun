import { numberLocale } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

import { claims } from "~/config/claims";
import { pathsConfig } from "~/config/paths";
import { getSession } from "~/lib/auth/server";
import { getLocale, getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";
import { CtaButton } from "~/modules/marketing/layout/cta-button";
import site from "~/modules/marketing/layout/site.module.css";

import { featureKey } from "./feature-key";
import { PlanPrice } from "./plan-price";
import { IS_PRICING_PUBLISHED } from "./plans";
import styles from "./pricing.module.css";

import type { PricingPlan } from "./plans";

interface PlanColumnsProps {
  readonly plans: readonly PricingPlan[];
  /** A billing text by its key. */
  readonly tb: (key: string) => string;
}

/**
 * The plans side by side: what each costs, its button, and only what sets it
 * apart. What every plan has stands once, under all of them.
 */
export const PlanColumns = async ({ plans, tb }: PlanColumnsProps) => {
  const [{ t }, locale, session] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getLocale(),
    getSession(),
  ]);
  const count = (value: number) => ({
    count: value,
    formatted: value.toLocaleString(numberLocale(locale)),
  });
  const shared = (plans[0]?.features ?? []).filter((feature) =>
    plans.every((plan) => plan.features.includes(feature)),
  );

  return (
    <>
      <div className={styles.room}>
        <ul className={styles.plans}>
          {plans.map((plan) => (
            <li
              key={plan.id}
              className={cn(styles.plan, plan.badge && styles.best)}
            >
              <h2>
                {tb(plan.name)} {plan.badge && <em>{tb(plan.badge)}</em>}
              </h2>
              <p className={styles.who}>{tb(plan.description)}</p>
              {IS_PRICING_PUBLISHED && <PlanPrice plan={plan} />}
              {plan.monthly === 0 || claims.paymentsLive ? (
                <CtaButton
                  initialSession={session}
                  label={t("landing.final.cta")}
                  detail={tb(plan.name)}
                  className={cn(
                    site.btn,
                    styles.action,
                    plan.monthly > 0 && site.two,
                  )}
                />
              ) : (
                <TurboLink
                  href={pathsConfig.marketing.contact}
                  className={cn(site.btn, site.two, styles.action)}
                >
                  {t("landing.pricing.cta")}
                  <span className="sr-only">: {tb(plan.name)}</span>
                </TurboLink>
              )}
              <ul className={styles.gets}>
                <li>
                  {t(
                    "landing.pricing.conversations",
                    count(plan.monthlyConversations),
                  )}
                </li>
                {/* The free plan's reply ceiling is low enough to matter. */}
                {plan.monthly === 0 && (
                  <li>
                    {t("landing.pricing.replies", count(plan.monthlyAiReplies))}
                  </li>
                )}
                <li>{t("landing.pricing.members", count(plan.members))}</li>
                {plan.features
                  .filter((feature) => !shared.includes(feature))
                  .map((feature) => (
                    <li key={feature}>{tb(featureKey(feature))}</li>
                  ))}
              </ul>
            </li>
          ))}
        </ul>
      </div>
      <div className={styles.every}>
        <p id="pricing-every-title">{t("landing.pricing.every")}</p>
        <ul aria-labelledby="pricing-every-title">
          {shared.map((feature) => (
            <li key={feature}>
              <Icons.Check aria-hidden />
              {tb(featureKey(feature))}
            </li>
          ))}
        </ul>
      </div>
    </>
  );
};
