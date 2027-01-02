import { isInviteOnlySignup } from "@workspace/auth/server";
import { VAT_RATE_BASIS_POINTS, getPlanEntitlements } from "@workspace/billing";
import { isKey, numberLocale } from "@workspace/i18n";
import { cn } from "@workspace/ui";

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
import { contactPath } from "~/modules/marketing/contact/utils/about";
import { CtaButton } from "~/modules/marketing/layout/cta-button";
import site from "~/modules/marketing/layout/site.module.css";

import styles from "./home.module.css";
import { priceParts } from "./price-parts";

import type { PricingPlan } from "~/modules/billing/pricing/plans";

/**
 * The plans side by side, from the billing catalog: riyals, before VAT, with
 * the total under each. The pricing page has the rest. No price shows while
 * `pricesPublished` is off.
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

  return (
    <section
      id="pricing"
      aria-labelledby="landing-pricing-title"
      className={styles.section}
    >
      <div className={site.frame}>
        <div className={styles.head}>
          <h2 id="landing-pricing-title">
            {t(claimKey("landing.pricing.title", claims.paymentsLive))}
          </h2>
          <p className={styles.say}>
            {t(claimKey("landing.pricing.body", claims.paymentsLive))}
          </p>
        </div>
        <div className={styles.plans}>
          {getPricingPlans().map((plan) => (
            <div key={plan.id} className={styles.plan}>
              <h3>
                {tb(plan.name)} {plan.badge && <em>{tb(plan.badge)}</em>}
              </h3>
              {IS_PRICING_PUBLISHED && (
                <PlanPrice plan={plan} locale={locale} t={t} />
              )}
              <ul>
                <li>
                  {t(
                    "landing.pricing.conversations",
                    count(plan.monthlyConversations),
                  )}
                </li>
                {/* The free plan's reply ceiling is low enough to matter. */}
                {plan.monthly === 0 && (
                  <li>
                    {t(
                      "landing.pricing.replies",
                      count(getPlanEntitlements(plan.id).maxMonthlyMessages),
                    )}
                  </li>
                )}
                <li>{t("landing.pricing.members", count(plan.members))}</li>
              </ul>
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
                  href={contactPath(plan.id)}
                  className={cn(site.btn, site.two, styles.action)}
                >
                  {t("landing.pricing.cta")}
                  <span className="sr-only">: {tb(plan.name)}</span>
                </TurboLink>
              )}
            </div>
          ))}
        </div>
        <div className={cn(styles.fine, styles.tiny)}>
          <p>{t("landing.pricing.counting")}</p>
          <p>
            {IS_PRICING_PUBLISHED &&
              t("landing.pricing.vatNote", {
                rate: VAT_RATE_BASIS_POINTS / 100,
              })}{" "}
            <TurboLink href={pathsConfig.marketing.pricing}>
              {t("landing.pricing.all")}
            </TurboLink>
          </p>
        </div>
      </div>
    </section>
  );
};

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
  const price = priceParts(net, plan.currency, locale);
  const total =
    withVat === null ? null : priceParts(withVat, plan.currency, locale);
  const small = [price.unitAfter, net > 0 && t("landing.pricing.perMonth")]
    .filter(Boolean)
    .join(" ");
  return (
    <>
      <p className={styles.num}>
        {[price.unitBefore, price.number].filter(Boolean).join(" ")}
        {small && " "}
        {small && <small>{small}</small>}
      </p>
      {net > 0 && total && (
        <p className={styles.tiny}>
          {t("landing.pricing.withVat", {
            amount: [total.unitBefore, total.number, total.unitAfter]
              .filter(Boolean)
              .join(" "),
          })}
        </p>
      )}
      {net === 0 && isInviteOnlySignup() && (
        <p className={styles.tiny}>{t("landing.pricing.inviteOnly")}</p>
      )}
    </>
  );
};
