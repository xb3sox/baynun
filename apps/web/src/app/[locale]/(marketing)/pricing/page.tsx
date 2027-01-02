import {
  Currency,
  FOUNDING_OFFER,
  TRIAL_DAYS,
  TRIAL_PLAN,
  VAT_RATE_BASIS_POINTS,
  isFoundingOfferOpen,
} from "@workspace/billing";
import { isKey, numberLocale } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { claimKey, claims } from "~/config/claims";
import { pathsConfig } from "~/config/paths";
import { getLocale, getTranslation } from "~/lib/i18n";
import { buildPricingJsonLd, toJsonLdScript } from "~/lib/json-ld";
import { getMetadata, seoOptions } from "~/lib/metadata";
import { toAbsoluteUrl } from "~/lib/seo";
import { BillingPeriodSwitch } from "~/modules/billing/pricing/billing-period-switch";
import { getRequestCurrency } from "~/modules/billing/pricing/currency";
import { PlanColumns } from "~/modules/billing/pricing/plan-columns";
import { PlanComparison } from "~/modules/billing/pricing/plan-comparison";
import {
  IS_PRICING_PUBLISHED,
  freeMonthsPerYear,
  getPricingPlans,
} from "~/modules/billing/pricing/plans";
import styles from "~/modules/billing/pricing/pricing.module.css";
import { TurboLink } from "~/modules/common/turbo-link";
import { contactPath } from "~/modules/marketing/contact/utils/about";
import {
  PageBand,
  PageHead,
  PageSplit,
  SitePage,
} from "~/modules/marketing/layout/page";
import site from "~/modules/marketing/layout/site.module.css";

export const generateMetadata = getMetadata({
  title: `marketing:${claimKey("landing.pricing.title", claims.paymentsLive)}`,
  description: `marketing:${claimKey("landing.pricing.body", claims.paymentsLive)}`,
  canonical: pathsConfig.marketing.pricing,
  // Indexed once prices are published (`claims.pricesPublished`, #121).
  ...(IS_PRICING_PUBLISHED ? {} : { robots: "noindex-follow" as const }),
});

interface PricingPageProps {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const PricingPage = async ({ searchParams }: PricingPageProps) => {
  const [{ t }, billing, locale, currency] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getTranslation({ ns: "billing" }),
    getLocale(),
    searchParams.then(({ currency }) => getRequestCurrency(currency)),
  ]);
  // SAR in Saudi Arabia, USD elsewhere, or the visitor's choice (#902).
  const plans = getPricingPlans(undefined, undefined, currency);
  const isUsd = currency === Currency.USD;
  // The SAR headline names riyals; USD visitors read the USD one (#902).
  const headlineKey = (key: "title" | "body") =>
    isUsd && !claims.paymentsLive
      ? (`landing.pricing.${key}Usd` as const)
      : claimKey(`landing.pricing.${key}`, claims.paymentsLive);
  /** Billing keys come from config, so check them before translating. */
  const tb = (key: string) =>
    isKey(key, billing.i18n, "billing") ? billing.t(key) : key;
  const number = (value: number) => value.toLocaleString(numberLocale(locale));
  const yearlyFreeMonths = Math.max(0, ...plans.map(freeMonthsPerYear));
  const jsonLd = buildPricingJsonLd({
    url: toAbsoluteUrl(seoOptions, locale, pathsConfig.marketing.pricing),
    name: t("product.title"),
    description: t(headlineKey("body")),
    // No offers (prices) until they are published.
    offers: (IS_PRICING_PUBLISHED ? plans : []).flatMap((plan) => [
      {
        name: tb(plan.name),
        price: plan.monthly / 100,
        currency: plan.currency,
        unitCode: "MON" as const,
      },
      ...(plan.yearly !== null && plan.yearly > 0
        ? [
            {
              name: tb(plan.name),
              price: plan.yearly / 100,
              currency: plan.currency,
              unitCode: "ANN" as const,
            },
          ]
        : []),
    ]),
  });

  return (
    <SitePage>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: toJsonLdScript(jsonLd) }}
      />
      <PageBand aria-labelledby="pricing-title">
        <BillingPeriodSwitch
          head={
            <PageHead
              id="pricing-title"
              title={t(headlineKey("title"))}
              line={t(headlineKey("body"))}
            />
          }
          currency={
            IS_PRICING_PUBLISHED
              ? {
                  current: currency,
                  label: t("landing.pricing.currency.label"),
                  names: {
                    [Currency.SAR]: t("landing.pricing.currency.sar"),
                    [Currency.USD]: t("landing.pricing.currency.usd"),
                  },
                }
              : undefined
          }
          label={t("landing.pricing.period.label")}
          monthly={t("landing.pricing.period.monthly")}
          yearly={t("landing.pricing.period.yearly", {
            count: yearlyFreeMonths,
          })}
        >
          <PlanColumns plans={plans} tb={tb} />
        </BillingPeriodSwitch>

        <div className={styles.fine}>
          <p>
            {t("landing.pricing.trial", {
              count: TRIAL_DAYS,
              plan: tb(`plan.${TRIAL_PLAN}.name`),
            })}
          </p>
          <p>{t("landing.pricing.counting")}</p>
          {IS_PRICING_PUBLISHED && (
            <p>
              {isUsd
                ? t("landing.pricing.usdNote")
                : t("landing.pricing.vatNote", {
                    rate: VAT_RATE_BASIS_POINTS / 100,
                  })}
            </p>
          )}
          {claims.whatsappLive && <p>{t("landing.pricing.metaFees")}</p>}
        </div>

        {IS_PRICING_PUBLISHED && isFoundingOfferOpen() && (
          <div id="founding" className={styles.offer}>
            <div>
              <h2>
                {t("landing.pricing.foundingTitle", {
                  stores: number(FOUNDING_OFFER.stores),
                  percent: number(FOUNDING_OFFER.percentOff),
                })}
              </h2>
              <p>
                {t("landing.pricing.founding", {
                  stores: number(FOUNDING_OFFER.stores),
                  percent: number(FOUNDING_OFFER.percentOff),
                  months: number(FOUNDING_OFFER.months),
                  date: new Intl.DateTimeFormat(locale, {
                    numberingSystem: "latn",
                    dateStyle: "long",
                    timeZone: "Asia/Riyadh",
                  }).format(FOUNDING_OFFER.signBefore),
                })}
              </p>
              <p>
                {t("landing.pricing.foundingHow", {
                  stores: number(FOUNDING_OFFER.stores),
                })}
              </p>
            </div>
            <TurboLink
              href={contactPath("founding")}
              className={cn(site.btn, site.two)}
            >
              {t("landing.pricing.foundingAsk")}
            </TurboLink>
          </div>
        )}
      </PageBand>

      <PageSplit
        titleId="pricing-compare-title"
        title={t("landing.pricing.compare.title")}
      >
        <PlanComparison plans={plans} tb={tb} />
      </PageSplit>

      <PageSplit
        titleId="pricing-questions-title"
        title={t("landing.pricing.questions.title")}
      >
        <div className={styles.ask}>
          <p>{t("landing.pricing.questions.body")}</p>
          <TurboLink
            href={pathsConfig.marketing.contact}
            className={cn(site.btn, site.two)}
          >
            {t("landing.pricing.cta")}
          </TurboLink>
        </div>
      </PageSplit>
    </SitePage>
  );
};

export default PricingPage;
