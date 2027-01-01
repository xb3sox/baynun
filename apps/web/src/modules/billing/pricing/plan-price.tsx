import { isInviteOnlySignup } from "@workspace/auth/server";
import { isFoundingOfferOpen } from "@workspace/billing";
import { cn } from "@workspace/ui";

import { claims } from "~/config/claims";
import { getLocale, getTranslation } from "~/lib/i18n";
import { priceParts } from "~/modules/marketing/home/price-parts";

import { freeMonthsPerYear, priceBreakdown } from "./plans";
import styles from "./pricing.module.css";

import type { PriceBreakdown, PricingPlan } from "./plans";

/** Both prices of a plan; the period switch shows one of them. */
export const PlanPrice = async ({ plan }: { plan: PricingPlan }) => {
  const { t } = await getTranslation({ ns: "marketing" });
  const months = freeMonthsPerYear(plan);
  const hasYearly = plan.yearly !== null && plan.yearly > 0;

  return (
    <div className={styles.price}>
      <div className={cn(hasYearly && styles.month)}>
        <PriceLines
          price={priceBreakdown(
            plan.monthly,
            isFoundingPriceShown(),
            plan.currency,
          )}
          per={t("landing.pricing.perMonth")}
          currency={plan.currency}
        />
      </div>
      {hasYearly && (
        <div className={styles.year}>
          <PriceLines
            price={priceBreakdown(
              plan.yearly ?? 0,
              isFoundingPriceShown(),
              plan.currency,
            )}
            per={t("landing.pricing.perYear")}
            currency={plan.currency}
          />
          {months > 0 && (
            <p className={styles.small}>
              {t("landing.pricing.savings", { count: months })}
            </p>
          )}
        </div>
      )}
    </div>
  );
};

interface PriceLinesProps {
  readonly price: PriceBreakdown;
  readonly per: string;
  readonly currency: string;
}

/** A price before VAT, with VAT, and its Founding-50 price (#590). */
const PriceLines = async ({ price, per, currency }: PriceLinesProps) => {
  const [{ t }, locale] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getLocale(),
  ]);
  const net = priceParts(price.net, currency, locale);
  const amount = (value: number) => {
    const { unitBefore, number, unitAfter } = priceParts(
      value,
      currency,
      locale,
    );
    return [withUnit(unitBefore, number), unitAfter].filter(Boolean).join(" ");
  };
  const unit = [net.unitAfter, price.net > 0 && per].filter(Boolean).join(" ");

  return (
    <>
      <p className={styles.num}>
        {withUnit(net.unitBefore, net.number)}
        {unit && " "}
        {unit && <small>{unit}</small>}
      </p>
      {price.net > 0 && price.withVat !== null && (
        <p className={styles.small}>
          {t("landing.pricing.withVat", { amount: amount(price.withVat) })}
        </p>
      )}
      {price.founding !== null && (
        <p className={cn(styles.small, styles.founding)}>
          {/* To the terms, further down the page. */}
          <a href="#founding">
            {t("landing.pricing.foundingPrice", {
              amount: amount(price.founding),
            })}
            {price.withVat !== null &&
              ` ${t("landing.pricing.foundingBeforeVat")}`}
          </a>
        </p>
      )}
      {price.net === 0 && isInviteOnlySignup() && (
        <p className={styles.small}>{t("landing.pricing.inviteOnly")}</p>
      )}
    </>
  );
};

/** "SAR 149", but "$39". */
const withUnit = (unit: string | null, number: string) =>
  unit ? `${unit}${unit === "$" ? "" : "\u00a0"}${number}` : number;

/**
 * Founding prices are shown while the offer is open and sales starts paid
 * plans: checkout does not apply the discount yet, so a price next to an
 * online checkout would not be the one charged.
 */
const isFoundingPriceShown = () =>
  isFoundingOfferOpen() && !claims.paymentsLive;
