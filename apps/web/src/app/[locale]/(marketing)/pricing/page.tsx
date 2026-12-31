import {
  Currency,
  FOUNDING_OFFER,
  TRIAL_DAYS,
  TRIAL_PLAN,
  VAT_RATE_BASIS_POINTS,
  formatPrice,
  isFoundingOfferOpen,
} from "@workspace/billing";
import { isKey, numberLocale } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";

import { claimKey, claims } from "~/config/claims";
import { pathsConfig } from "~/config/paths";
import { getSession } from "~/lib/auth/server";
import { getLocale, getTranslation } from "~/lib/i18n";
import { buildPricingJsonLd, toJsonLdScript } from "~/lib/json-ld";
import { getMetadata, seoOptions } from "~/lib/metadata";
import { toAbsoluteUrl } from "~/lib/seo";
import { BillingPeriodSwitch } from "~/modules/billing/pricing/billing-period-switch";
import { getRequestCurrency } from "~/modules/billing/pricing/currency";
import {
  IS_PRICING_PUBLISHED,
  freeMonthsPerYear,
  getPricingPlans,
  priceBreakdown,
} from "~/modules/billing/pricing/plans";
import { TurboLink } from "~/modules/common/turbo-link";
import { Container } from "~/modules/marketing/home/primitives";
import { CtaButton } from "~/modules/marketing/layout/cta-button";

import type {
  PriceBreakdown,
  PricingPlan,
} from "~/modules/billing/pricing/plans";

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
  const [{ t }, billing, locale, session, currency] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getTranslation({ ns: "billing" }),
    getLocale(),
    getSession(),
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
    <section
      aria-labelledby="pricing-title"
      className="pt-10 pb-16 sm:pt-16 sm:pb-24"
    >
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: toJsonLdScript(jsonLd) }}
      />
      <Container>
        <div className="mx-auto flex max-w-2xl flex-col items-center gap-4 text-center">
          <h1
            id="pricing-title"
            className="font-heading text-4xl leading-[1.1] font-bold tracking-[-0.02em] text-balance md:text-5xl rtl:leading-[1.3]"
          >
            {t(headlineKey("title"))}
          </h1>
          <p className="text-muted-foreground text-lg text-pretty">
            {t(headlineKey("body"))}
          </p>
        </div>

        <BillingPeriodSwitch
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
          <ul className="mx-auto mt-8 grid max-w-5xl gap-6 md:grid-cols-3">
            {plans.map((plan) => (
              <li
                key={plan.id}
                className={cn(
                  "bg-card data-[featured=true]:border-primary flex flex-col gap-5 rounded-2xl border p-6 md:grid md:grid-rows-subgrid",
                  // Align prices and features even when a description wraps.
                  IS_PRICING_PUBLISHED ? "md:row-span-5" : "md:row-span-4",
                )}
                data-featured={plan.badge ? "true" : "false"}
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-lg font-semibold">{tb(plan.name)}</h2>
                  {plan.badge && (
                    <span className="bg-primary text-primary-foreground rounded-full px-2.5 py-0.5 text-xs font-medium">
                      {tb(plan.badge)}
                    </span>
                  )}
                </div>
                <p className="text-muted-foreground text-sm">
                  {tb(plan.description)}
                </p>
                {IS_PRICING_PUBLISHED && (
                  <PlanPrice plan={plan} locale={locale} t={t} />
                )}
                <ul className="flex flex-col gap-2 text-sm">
                  <li className="flex items-center gap-2 font-medium">
                    <Icons.Check className="size-4 shrink-0" />
                    {t("landing.pricing.conversations", {
                      count: plan.monthlyConversations,
                      formatted:
                        plan.monthlyConversations.toLocaleString(locale),
                    })}
                  </li>
                  {/* The free plan's reply ceiling is low enough to matter. */}
                  {plan.monthly === 0 && (
                    <li className="flex items-center gap-2">
                      <Icons.Check className="size-4 shrink-0" />
                      {t("landing.pricing.replies", {
                        count: plan.monthlyAiReplies,
                        formatted: plan.monthlyAiReplies.toLocaleString(
                          numberLocale(locale),
                        ),
                      })}
                    </li>
                  )}
                  <li className="flex items-center gap-2">
                    <Icons.Check className="size-4 shrink-0" />
                    {t("landing.pricing.members", {
                      count: plan.members,
                      formatted: plan.members.toLocaleString(locale),
                    })}
                  </li>
                  {plan.features.map((feature) => (
                    <li key={feature} className="flex items-center gap-2">
                      <Icons.Check className="size-4 shrink-0" />
                      {tb(`feature.${toFeatureKey(feature)}`)}
                    </li>
                  ))}
                </ul>
                <div className="mt-auto">
                  {plan.monthly === 0 || claims.paymentsLive ? (
                    <CtaButton
                      initialSession={session}
                      className={buttonVariants({ className: "w-full" })}
                    />
                  ) : (
                    <TurboLink
                      href={pathsConfig.marketing.contact}
                      className={buttonVariants({
                        variant: "outline",
                        className: "w-full",
                      })}
                    >
                      {t("landing.pricing.cta")}
                    </TurboLink>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </BillingPeriodSwitch>

        <div className="text-muted-foreground mx-auto mt-8 flex max-w-2xl flex-col gap-2 text-center text-sm">
          <p>
            {t("landing.pricing.trial", {
              count: TRIAL_DAYS,
              plan: tb(`plan.${TRIAL_PLAN}.name`),
            })}
          </p>
          {IS_PRICING_PUBLISHED && isFoundingOfferOpen() && (
            <p className="text-foreground font-medium">
              {t("landing.pricing.founding", {
                stores: FOUNDING_OFFER.stores.toLocaleString(locale),
                percent: FOUNDING_OFFER.percentOff.toLocaleString(locale),
                months: FOUNDING_OFFER.months.toLocaleString(locale),
                date: new Intl.DateTimeFormat(locale, {
                  numberingSystem: "latn",
                  dateStyle: "long",
                  timeZone: "Asia/Riyadh",
                }).format(FOUNDING_OFFER.signBefore),
              })}{" "}
              {t("landing.pricing.foundingHow", {
                stores: FOUNDING_OFFER.stores.toLocaleString(locale),
              })}{" "}
              <TurboLink
                href={pathsConfig.marketing.contact}
                className="underline underline-offset-4"
              >
                {t("landing.pricing.foundingAsk")}
              </TurboLink>
            </p>
          )}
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

        <PlanComparison plans={plans} locale={locale} t={t} tb={tb} />

        <div className="mx-auto mt-16 flex max-w-5xl flex-col items-start gap-4 border-t pt-10 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-1">
            <h2 className="font-heading text-xl font-bold">
              {t("landing.pricing.questions.title")}
            </h2>
            <p className="text-muted-foreground text-pretty">
              {t("landing.pricing.questions.body")}
            </p>
          </div>
          <TurboLink
            href={pathsConfig.marketing.contact}
            className={buttonVariants({
              variant: "outline",
              className: "shrink-0",
            })}
          >
            {t("landing.pricing.cta")}
          </TurboLink>
        </div>
      </Container>
    </section>
  );
};

type Translate = Awaited<ReturnType<typeof getTranslation>>["t"];

interface PlanComparisonProps {
  readonly plans: readonly PricingPlan[];
  readonly locale: string;
  readonly t: Translate;
  readonly tb: (key: string) => string;
}

/** Every plan side by side: its quota, seats and each feature (#294). */
const PlanComparison = ({ plans, locale, t, tb }: PlanComparisonProps) => {
  const features = [...new Set(plans.flatMap((plan) => plan.features))];
  const number = (value: number) => value.toLocaleString(numberLocale(locale));

  return (
    <section
      aria-labelledby="pricing-compare-title"
      className="mx-auto mt-16 flex max-w-5xl flex-col gap-6"
    >
      <h2
        id="pricing-compare-title"
        className="font-heading text-2xl font-bold sm:text-3xl rtl:leading-snug"
      >
        {t("landing.pricing.compare.title")}
      </h2>
      <Table className="table-fixed [&_th]:wrap-anywhere">
        <TableCaption className="sr-only">
          {t("landing.pricing.compare.title")}
        </TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead
              scope="col"
              className="w-2/5 px-2 whitespace-normal sm:px-4"
            >
              {t("landing.pricing.compare.feature")}
            </TableHead>
            {plans.map((plan) => (
              <TableHead
                key={plan.id}
                scope="col"
                className="px-2 text-center whitespace-normal sm:px-4"
              >
                {tb(plan.name)}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableHead
              scope="row"
              className="px-2 font-normal whitespace-normal sm:px-4"
            >
              {t("landing.pricing.compare.conversations")}
            </TableHead>
            {plans.map((plan) => (
              <TableCell
                key={plan.id}
                className="px-2 text-center tabular-nums sm:px-4"
              >
                {number(plan.monthlyConversations)}
              </TableCell>
            ))}
          </TableRow>
          <TableRow>
            <TableHead
              scope="row"
              className="px-2 font-normal whitespace-normal sm:px-4"
            >
              {t("landing.pricing.compare.replies")}
            </TableHead>
            {plans.map((plan) => (
              <TableCell
                key={plan.id}
                className="px-2 text-center tabular-nums sm:px-4"
              >
                {number(plan.monthlyAiReplies)}
              </TableCell>
            ))}
          </TableRow>
          <TableRow>
            <TableHead
              scope="row"
              className="px-2 font-normal whitespace-normal sm:px-4"
            >
              {t("landing.pricing.compare.members")}
            </TableHead>
            {plans.map((plan) => (
              <TableCell
                key={plan.id}
                className="px-2 text-center tabular-nums sm:px-4"
              >
                {number(plan.members)}
              </TableCell>
            ))}
          </TableRow>
          {features.map((feature) => (
            <TableRow key={feature}>
              <TableHead
                scope="row"
                className="px-2 font-normal whitespace-normal sm:px-4"
              >
                {tb(`feature.${toFeatureKey(feature)}`)}
              </TableHead>
              {plans.map((plan) => (
                <TableCell key={plan.id} className="px-2 text-center sm:px-4">
                  {plan.features.includes(feature) ? (
                    <>
                      <Icons.Check
                        aria-hidden
                        className="text-primary mx-auto size-4"
                      />
                      <span className="sr-only">
                        {t("landing.pricing.compare.included")}
                      </span>
                    </>
                  ) : (
                    <>
                      <span aria-hidden className="text-muted-foreground">
                        —
                      </span>
                      <span className="sr-only">
                        {t("landing.pricing.compare.notIncluded")}
                      </span>
                    </>
                  )}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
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
  t: Awaited<ReturnType<typeof getTranslation>>["t"];
}) => {
  const months = freeMonthsPerYear(plan);
  const hasYearly = plan.yearly !== null && plan.yearly > 0;
  const amount = (value: number) =>
    formatPrice({ amount: value, currency: plan.currency }, locale);
  return (
    <div className="flex min-h-14 flex-col gap-1">
      <div
        className={cn(
          "flex flex-col gap-1",
          hasYearly && "group-data-[period=year]/period:hidden",
        )}
      >
        <PriceLines
          price={priceBreakdown(
            plan.monthly,
            isFoundingPriceShown(),
            plan.currency,
          )}
          per={t("landing.pricing.perMonth")}
          amount={amount}
          t={t}
        />
      </div>
      {hasYearly && (
        <div className="hidden flex-col gap-1 group-data-[period=year]/period:flex">
          <PriceLines
            price={priceBreakdown(
              plan.yearly ?? 0,
              isFoundingPriceShown(),
              plan.currency,
            )}
            per={t("landing.pricing.perYear")}
            amount={amount}
            t={t}
          />
          {months > 0 && (
            <p className="text-muted-foreground text-xs">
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
  readonly amount: (value: number) => string;
  readonly t: Awaited<ReturnType<typeof getTranslation>>["t"];
}

/** A price before VAT, with VAT, and its Founding-50 price (#590). */
const PriceLines = ({ price, per, amount, t }: PriceLinesProps) => (
  <>
    <p className="flex flex-wrap items-baseline gap-1">
      <span className="text-3xl font-semibold tabular-nums">
        <bdi>{amount(price.net)}</bdi>
      </span>
      <span className="text-muted-foreground text-sm">{per}</span>
    </p>
    {price.net > 0 && price.withVat !== null && (
      <p className="text-foreground text-sm font-medium tabular-nums">
        {t("landing.pricing.withVat", { amount: amount(price.withVat) })}
      </p>
    )}
    {price.founding !== null && (
      <p className="text-foreground text-sm font-medium tabular-nums">
        {t("landing.pricing.foundingPrice", {
          amount: amount(price.founding),
        })}
      </p>
    )}
  </>
);

/**
 * Founding prices are shown while the offer is open and sales starts paid
 * plans: checkout does not apply the discount yet, so a price next to an
 * online checkout would not be the one charged.
 */
const isFoundingPriceShown = () =>
  isFoundingOfferOpen() && !claims.paymentsLive;

/** `WEBSITE_WIDGET` → `websiteWidget`, the billing.json `feature.*` key. */
const toFeatureKey = (feature: string) =>
  feature
    .toLowerCase()
    .replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());

export default PricingPage;
