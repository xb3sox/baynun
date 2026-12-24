import {
  VAT_RATE_BASIS_POINTS,
  formatPrice,
  getPlanEntitlements,
} from "@workspace/billing";
import { isKey, numberLocale } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { buttonVariants } from "@workspace/ui-web/button";

import { claimKey, claims } from "~/config/claims";
import { pathsConfig } from "~/config/paths";
import { getSession } from "~/lib/auth/server";
import { getLocale, getTranslation } from "~/lib/i18n";
import {
  IS_PRICING_PUBLISHED,
  getPricingPlans,
  priceBreakdown,
} from "~/modules/billing/pricing/plans";
import { TurboLink } from "~/modules/common/turbo-link";
import { CtaButton } from "~/modules/marketing/layout/cta-button";

import styles from "./landing.module.css";
import { Container } from "./primitives";

import type { PricingPlan } from "~/modules/billing/pricing/plans";

/**
 * The plans in one ruled list, from the billing catalog: riyals, before VAT,
 * with the total beside it. The pricing page has the rest. No price shows
 * while `pricesPublished` is off.
 */
export const Pricing = async () => {
  const [{ t }, billing, locale, session] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getTranslation({ ns: "billing" }),
    getLocale(),
    getSession(),
  ]);
  /** Billing keys come from config, so check them before translating. */
  const tb = (key: string) =>
    isKey(key, billing.i18n, "billing") ? billing.t(key) : key;
  const count = (value: number) => ({
    count: value,
    formatted: value.toLocaleString(numberLocale(locale)),
  });
  const plans = getPricingPlans();

  return (
    <section
      id="pricing"
      aria-labelledby="landing-pricing-title"
      className={styles.pricing}
    >
      <Container>
        <h2 id="landing-pricing-title" className="type-h2 text-balance">
          {t(claimKey("landing.pricing.title", claims.paymentsLive))}
        </h2>
        <ul className="mt-8 min-[940px]:mt-10">
          {plans.map((plan) => (
            <li key={plan.id} className={cn(styles.axis, styles.plan)}>
              <div className={styles.planHead}>
                <h3 className="text-[1.75rem] leading-snug">{tb(plan.name)}</h3>
                {IS_PRICING_PUBLISHED ? (
                  <PlanPrice plan={plan} locale={locale} t={t} />
                ) : null}
              </div>
              <div className={styles.planBody}>
                <ul>
                  <li>
                    {t(
                      "landing.pricing.conversations",
                      count(plan.monthlyConversations),
                    )}
                  </li>
                  <li>{t("landing.pricing.members", count(plan.members))}</li>
                  {/* The free plan's reply ceiling is low enough to matter. */}
                  {plan.monthly === 0 ? (
                    <li>
                      {t(
                        "landing.pricing.replies",
                        count(getPlanEntitlements(plan.id).maxMonthlyMessages),
                      )}
                    </li>
                  ) : null}
                  {plan.features.includes("APPOINTMENTS") ? (
                    <li>{tb("feature.appointments")}</li>
                  ) : null}
                </ul>
                {plan.monthly === 0 || claims.paymentsLive ? (
                  <CtaButton
                    initialSession={session}
                    label={t("landing.final.cta")}
                    detail={tb(plan.name)}
                    className={planButton}
                  />
                ) : (
                  <TurboLink
                    href={pathsConfig.marketing.contact}
                    className={planButton}
                  >
                    {t("landing.pricing.cta")}
                    <span className="sr-only">: {tb(plan.name)}</span>
                  </TurboLink>
                )}
              </div>
            </li>
          ))}
        </ul>
        {IS_PRICING_PUBLISHED ? (
          <p className="type-body text-muted-foreground mt-6 font-medium">
            {t("landing.pricing.vatNote", {
              rate: VAT_RATE_BASIS_POINTS / 100,
            })}
          </p>
        ) : null}
      </Container>
    </section>
  );
};

const planButton = buttonVariants({
  size: "lg",
  variant: "outline",
  className: "min-w-36 font-semibold",
});

const PlanPrice = ({
  plan,
  locale,
  t,
}: {
  plan: PricingPlan;
  locale: string;
  t: Awaited<ReturnType<typeof getTranslation<"marketing">>>["t"];
}) => {
  const { net, withVat } = priceBreakdown(plan.monthly, false, plan.currency);
  const price = (amount: number) =>
    formatPrice({ amount, currency: plan.currency }, locale);
  return (
    <div className="text-muted-foreground font-medium">
      <p className="flex flex-wrap items-baseline gap-x-2 text-lg">
        <span className={styles.price}>{price(net)}</span>
        {net > 0 ? t("landing.pricing.perMonth") : null}
      </p>
      {net > 0 && withVat !== null ? (
        <p className="text-base">
          {t("landing.pricing.withVat", { amount: price(withVat) })}
        </p>
      ) : null}
    </div>
  );
};
