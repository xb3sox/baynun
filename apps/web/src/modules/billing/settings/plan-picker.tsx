"use client";

import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { isAPIError } from "@workspace/api/utils";
import { Currency, FOUNDING_OFFER } from "@workspace/billing";
import { isKey, useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Badge } from "@workspace/ui-web/badge";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { CheckItem, featureKeyOf } from "~/modules/billing/features-list";
import { formatSar } from "~/modules/billing/invoices/format";
import { billing } from "~/modules/billing/lib/api";
import { BillingPeriod } from "~/modules/billing/pricing/billing-period-switch";
import {
  freeMonthsPerYear,
  priceBreakdown,
} from "~/modules/billing/pricing/plans";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { TurboLink } from "~/modules/common/turbo-link";
import { contactPath } from "~/modules/marketing/contact/utils/about";
import { formatCount } from "~/modules/overview/lib/format";

import type { BillingPlan } from "@workspace/billing";
import type { ReactNode } from "react";
import type { PricingPlan } from "~/modules/billing/pricing/plans";

const PRICE_CHANGED = "billing:error.priceChanged";
/** The provider would charge another total: trying again cannot help. */
const PAYMENT_UNAVAILABLE = "billing:error.paymentUnavailable";

/** Refusals that tell the customer what to do; others stay general. */
const REFUSAL_CODES: ReadonlySet<string> = new Set([
  "billing:error.subscriptionAlreadyActive",
  "billing:error.refundedSubscriptionRenews",
  PRICE_CHANGED,
]);

/** What checkout would charge this workspace (`/billing/founding`, #1033). */
export interface PlanOffer {
  readonly reason: "granted" | "eligible" | "used" | "none" | "full" | "closed";
  readonly months: number;
  readonly planId: string | null;
  readonly endsAt: string | null;
  /** A new subscription after a cancelled one is at list price. */
  readonly isLostOnCancel: boolean;
  readonly quotes: readonly {
    readonly variantId: string;
    readonly net: number;
    readonly vat: number | null;
    readonly total: number;
    readonly isFounding: boolean;
  }[];
}

interface PlanPickerProps {
  /** Plans in every currency offered; a switch shows when there are two. */
  readonly plans: readonly PricingPlan[];
  /** By the visitor's country (#902): SAR in Saudi Arabia, else USD. */
  readonly defaultCurrency?: Currency;
  readonly referenceId: string;
  /** Paid checkout is on (`PAID_CHECKOUT_ENABLED` and `paymentsLive`). */
  readonly canCheckout: boolean;
  /** Read on the server, so server and browser render the same prices. */
  readonly isFoundingOpen: boolean;
  /**
   * The plan of the active paid period, if any (#95). Then only higher plans
   * are offered, through sales: checkout would sell a second period beside
   * the active one, and Moyasar has no portal to change plans.
   */
  readonly currentPlanId?: BillingPlan;
  /** The server's prices for this workspace, shown next to checkout. */
  readonly offer?: PlanOffer | null;
}

/**
 * Paid plans with a monthly / yearly switch (#590), for owners and admins
 * (the page checks billing `create`, as the checkout API does). Prices come
 * from the billing config: before VAT, with VAT, and the Founding-50 price
 * while the offer is open and sales starts plans. Next to a checkout button
 * the founding price shows only from the server's `offer` for this
 * workspace, with why it does or does not get it (#1033). Choosing a plan
 * opens the provider's hosted checkout (Stripe, #839), which is refused if it
 * would charge another total than the one shown. If the provider's own total
 * is the wrong one, that plan links to sales from then on. While paid checkout
 * is off the button links to sales instead.
 */
export const PlanPicker = ({
  plans: allPlans,
  defaultCurrency = Currency.SAR,
  referenceId,
  canCheckout,
  isFoundingOpen,
  currentPlanId,
  offer: serverOffer,
}: PlanPickerProps) => {
  const { t, i18n } = useTranslation("billing");
  const router = useRouter();
  const [period, setPeriod] = useState<BillingPeriod>(BillingPeriod.MONTH);
  const currencies = Object.values(Currency).filter((c) =>
    allPlans.some((plan) => plan.currency.toLowerCase() === c),
  );
  const [currency, setCurrency] = useState<Currency>(
    currencies.includes(defaultCurrency)
      ? defaultCurrency
      : (currencies[0] ?? Currency.SAR),
  );
  /** Variants the provider cannot charge at the total shown. */
  const [refused, setRefused] = useState<ReadonlySet<string>>(new Set());
  const refusal = useRef<HTMLDivElement>(null);
  // The button pressed is gone: move on to what replaces it.
  useEffect(() => {
    if (refused.size) refusal.current?.focus();
  }, [refused]);
  const isUsd = currency === Currency.USD;
  const plans = allPlans.filter(
    (plan) => plan.currency.toLowerCase() === currency,
  );
  const current = plans.find((plan) => plan.id === currentPlanId);
  const isUpgrade = currentPlanId !== undefined;
  const isCheckout = canCheckout && !isUpgrade;
  const offer = isCheckout ? serverOffer : null;
  const paid = plans.filter(
    (plan) => plan.monthly > 0 && plan.monthly > (current?.monthly ?? 0),
  );
  const freeMonths = Math.max(0, ...paid.map(freeMonthsPerYear));
  const isYear = period === BillingPeriod.YEAR;
  // A plan without a yearly variant is not offered yearly.
  const shown = isYear ? paid.filter((plan) => plan.variantIds.year) : paid;
  const isRefused = ({ variantIds }: PricingPlan) =>
    refused.has((isYear && variantIds.year) || variantIds.month);
  const refusedPlans = shown.filter(isRefused);
  const canPayInUsd =
    !isUsd &&
    currencies.includes(Currency.USD) &&
    !allPlans.some(
      ({ currency: other, variantIds: { month, year } }) =>
        other.toLowerCase() === Currency.USD &&
        (refused.has(month) || (year !== null && refused.has(year))),
    );

  const checkout = useMutation({
    ...billing.mutations.checkout.create,
    onSuccess: ({ url }) => {
      if (!url) {
        toast.add({ title: t("error.checkout"), type: "error" });
        return;
      }
      router.push(url);
    },
    onError: ({ cause }, { json }) => {
      const code = isAPIError(cause) ? cause.code : undefined;
      if (code === PAYMENT_UNAVAILABLE) {
        setRefused((known) => new Set(known).add(json.variant.id));
        return;
      }
      toast.add({
        title:
          code && REFUSAL_CODES.has(code) && isKey(code, i18n, "billing")
            ? t(code)
            : t("error.checkout"),
        type: "error",
      });
      if (code === PRICE_CHANGED) router.refresh();
    },
  });

  const handleChoose = (variantId: string, shownTotal: number) => {
    const back = window.location.href;
    checkout.mutate({
      json: {
        variant: { id: variantId },
        referenceId,
        shownTotal,
        redirect: { success: back, cancel: back },
      },
    });
  };

  const options = [
    { value: BillingPeriod.MONTH, text: t("settings.plans.monthly") },
    {
      value: BillingPeriod.YEAR,
      text: t("settings.plans.yearly", { count: freeMonths }),
    },
  ] as const;

  if (!paid.length) {
    return null;
  }

  const currentName = current
    ? isKey(current.name, i18n, "billing")
      ? t(current.name)
      : current.name
    : "";

  return (
    <SettingsCard data-testid="billing-plans">
      <SettingsCardHeader>
        <SettingsCardTitle>
          {t(
            isUpgrade ? "settings.plans.upgradeTitle" : "settings.plans.title",
          )}
        </SettingsCardTitle>
        <SettingsCardDescription>
          {isUpgrade
            ? t("settings.plans.upgradeDescription", { plan: currentName })
            : t(
                canCheckout
                  ? "settings.plans.descriptionLive"
                  : isUsd
                    ? "settings.plans.descriptionUsd"
                    : "settings.plans.description",
              )}
        </SettingsCardDescription>
      </SettingsCardHeader>

      <SettingsCardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap gap-2 max-sm:flex-col">
          <ToggleGroup
            label={t("settings.plans.periodLabel")}
            options={options}
            value={period}
            onChange={setPeriod}
          />
          {currencies.length > 1 && (
            <ToggleGroup
              label={t("settings.plans.currencyLabel")}
              options={currencies.map((value) => ({
                value,
                text: t(
                  value === Currency.USD
                    ? "settings.plans.currencyUsd"
                    : "settings.plans.currencySar",
                ),
              }))}
              value={currency}
              onChange={setCurrency}
            />
          )}
        </div>

        {offer && <OfferReason offer={offer} />}

        {refusedPlans.length > 0 && (
          <Alert ref={refusal} tabIndex={-1} variant="destructive">
            <AlertDescription>
              <p>
                {t("error.paymentUnavailable")}
                {canPayInUsd && <> {t("settings.plans.payInUsd")}</>}
              </p>
              <TurboLink
                href={
                  refusedPlans.length === 1 && refusedPlans[0]
                    ? contactPath(refusedPlans[0].id)
                    : pathsConfig.marketing.contact
                }
                className="font-medium underline underline-offset-4"
              >
                {t("settings.plans.talkToUs")}
              </TurboLink>
            </AlertDescription>
          </Alert>
        )}

        <ul className="grid gap-4 md:grid-cols-2">
          {shown.map((plan) => {
            const variantId = isYear
              ? (plan.variantIds.year ?? plan.variantIds.month)
              : plan.variantIds.month;
            const price = priceBreakdown(
              isYear ? (plan.yearly ?? plan.monthly) : plan.monthly,
              // Founding 50 is for new customers, not upgrades.
              isFoundingOpen && !canCheckout && !isUpgrade,
              plan.currency,
            );
            // SAR keys name riyals; USD keys name dollars (#902).
            const priceKey = isUsd
              ? isYear
                ? "settings.plans.pricePerYearUsd"
                : "settings.plans.pricePerMonthUsd"
              : isYear
                ? "settings.plans.pricePerYear"
                : "settings.plans.pricePerMonth";
            const foundingKey = isUsd
              ? "settings.plans.foundingPriceUsd"
              : "settings.plans.foundingPrice";
            const quote = offer?.quotes.find((q) => q.variantId === variantId);
            const name = isKey(plan.name, i18n, "billing")
              ? t(plan.name)
              : plan.name;
            // One filled button: the plan we recommend. Moving up from a plan
            // is never the page's main step.
            const buttonVariant =
              plan.badge !== null && !isUpgrade ? "default" : "outline";
            const isChoosing =
              checkout.isPending &&
              checkout.variables.json.variant.id === variantId;
            return (
              <li
                key={plan.id}
                data-testid="billing-plan"
                className="bg-card flex flex-col gap-4 rounded-xl border p-5 md:row-span-3 md:grid md:grid-rows-subgrid"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="mb-1 flex min-h-6 flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">{name}</h3>
                    {plan.badge !== null && !isUpgrade && (
                      <Badge variant="secondary">
                        {isKey(plan.badge, i18n, "billing")
                          ? t(plan.badge)
                          : plan.badge}
                      </Badge>
                    )}
                  </div>
                  <span className="text-lg font-semibold tabular-nums">
                    {t(priceKey, {
                      amount: formatSar(quote?.net ?? price.net),
                    })}
                  </span>
                  {quote && (
                    <span className="text-sm tabular-nums">
                      {quote.vat === null
                        ? t("settings.plans.payNowUsd", {
                            total: formatSar(quote.total),
                          })
                        : t("settings.plans.payNow", {
                            total: formatSar(quote.total),
                            vat: formatSar(quote.vat),
                          })}
                    </span>
                  )}
                  {offer && quote?.isFounding && (
                    <span className="text-sm font-medium tabular-nums">
                      {t("settings.plans.founding.locked", {
                        months: offer.months,
                      })}
                    </span>
                  )}
                  {quote?.isFounding && (
                    <span className="text-muted-foreground text-sm tabular-nums">
                      {t(
                        price.withVat === null
                          ? "settings.plans.founding.then"
                          : "settings.plans.founding.thenVat",
                        {
                          price: t(priceKey, { amount: formatSar(price.net) }),
                          total: formatSar(price.withVat ?? price.net),
                        },
                      )}
                    </span>
                  )}
                  {!quote && price.withVat !== null && (
                    <span className="text-muted-foreground text-sm tabular-nums">
                      {t("settings.plans.withVat", {
                        amount: formatSar(price.withVat),
                      })}
                    </span>
                  )}
                  {price.founding !== null && (
                    <span className="text-sm font-medium tabular-nums">
                      {t(foundingKey, {
                        amount: formatSar(price.founding),
                      })}
                    </span>
                  )}
                </div>
                <div className="*:w-full">
                  {isCheckout && !isRefused(plan) ? (
                    <Button
                      variant={buttonVariant}
                      aria-label={t("settings.plans.chooseLabel", {
                        plan: name,
                      })}
                      disabled={checkout.isPending}
                      onClick={() =>
                        handleChoose(
                          variantId,
                          quote?.total ?? price.withVat ?? price.net,
                        )
                      }
                    >
                      {isChoosing && <Spinner className="size-4" />}
                      {t("settings.plans.choose")}
                    </Button>
                  ) : (
                    <TurboLink
                      href={contactPath(plan.id)}
                      className={buttonVariants({ variant: buttonVariant })}
                    >
                      {t("settings.plans.talkToUs")}
                    </TurboLink>
                  )}
                </div>
                <PlanIncludes
                  isFolded={isUpgrade}
                  label={t("settings.plans.includes.label", { plan: name })}
                >
                  <CheckItem>
                    {t("settings.plans.includes.conversations", {
                      value: formatCount(
                        plan.monthlyConversations,
                        i18n.language,
                      ),
                    })}
                  </CheckItem>
                  <CheckItem>
                    {t("settings.plans.includes.members", {
                      value: formatCount(plan.members, i18n.language),
                    })}
                  </CheckItem>
                  {plan.features.map((feature) => {
                    const key = featureKeyOf(feature);
                    return (
                      <CheckItem key={feature}>
                        {isKey(key, i18n, "billing") ? t(key) : key}
                      </CheckItem>
                    );
                  })}
                </PlanIncludes>
              </li>
            );
          })}
        </ul>
      </SettingsCardContent>
    </SettingsCard>
  );
};

/** What a plan includes. Next to a plan of your own, a phone folds it. */
const PlanIncludes = ({
  label,
  isFolded,
  children,
}: {
  readonly label: string;
  readonly isFolded: boolean;
  readonly children: ReactNode;
}) => {
  const { t } = useTranslation("billing");
  const list = (
    <ul aria-label={label} className="flex flex-col gap-2 text-sm">
      {children}
    </ul>
  );
  if (!isFolded) return list;
  return (
    <>
      <details className="group/includes -my-2 text-sm md:hidden">
        <summary className="focus-visible:outline-ring flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-md font-medium outline-none focus-visible:outline-2 focus-visible:outline-solid [&::-webkit-details-marker]:hidden">
          {t("settings.plans.includes.show")}
          <Icons.ChevronDown
            aria-hidden
            className="text-muted-foreground size-4 transition-transform group-open/includes:rotate-180"
          />
        </summary>
        <div className="py-2">{list}</div>
      </details>
      <div className="max-md:hidden">{list}</div>
    </>
  );
};

/** Why this workspace does or does not get the founding price. */
const OfferReason = ({ offer }: { readonly offer: PlanOffer }) => {
  const { t, i18n } = useTranslation("billing");
  const { reason, months, planId, endsAt, isLostOnCancel } = offer;
  const planKey = `plan.${planId ?? ""}.name`;
  const texts = {
    granted: () =>
      t("settings.plans.founding.granted", {
        percent: FOUNDING_OFFER.percentOff,
        months,
        date: new Intl.DateTimeFormat(i18n.language, {
          numberingSystem: "latn",
          dateStyle: "long",
          timeZone: "Asia/Riyadh",
        }).format(FOUNDING_OFFER.signBefore),
      }),
    none: () =>
      t("settings.plans.founding.none", {
        percent: FOUNDING_OFFER.percentOff,
        months,
      }),
    full: () =>
      t("settings.plans.founding.full", { stores: FOUNDING_OFFER.stores }),
    closed: () => t("settings.plans.founding.closed"),
    used: () =>
      t("settings.plans.founding.used", {
        plan: isKey(planKey, i18n, "billing") ? t(planKey) : (planId ?? ""),
        date: endsAt
          ? new Intl.DateTimeFormat(i18n.language, {
              numberingSystem: "latn",
              dateStyle: "long",
              timeZone: "Asia/Riyadh",
            }).format(new Date(endsAt))
          : "",
      }),
  };
  const isUnpaid = reason === "granted" || reason === "eligible";
  return (
    <p
      data-testid="founding-reason"
      className="max-w-prose text-sm text-pretty"
    >
      {texts[isUnpaid ? "granted" : reason]()}
      {isUnpaid && isLostOnCancel && (
        <> {t("settings.plans.founding.lostOnCancel")}</>
      )}
      {reason === "none" && (
        <>
          {" "}
          <TurboLink
            href={contactPath("founding")}
            className="font-medium underline underline-offset-4"
          >
            {t("settings.plans.founding.ask")}
          </TurboLink>
        </>
      )}
    </p>
  );
};

interface ToggleGroupProps<Value extends string> {
  readonly label: string;
  readonly options: readonly { readonly value: Value; readonly text: string }[];
  readonly value: Value;
  readonly onChange: (value: Value) => void;
}

/** Looks like the app's `Segmented`; each option is a pressed button. */
const ToggleGroup = <Value extends string>({
  label,
  options,
  value,
  onChange,
}: ToggleGroupProps<Value>) => (
  <div
    role="group"
    aria-label={label}
    className="bg-muted inline-flex w-fit max-w-full items-stretch gap-0.5 overflow-x-auto rounded-lg p-0.5 max-sm:w-full"
  >
    {options.map((option) => (
      <button
        key={option.value}
        type="button"
        aria-pressed={value === option.value}
        onClick={() => onChange(option.value)}
        className="text-muted-foreground hover:text-foreground aria-pressed:border-input aria-pressed:bg-background aria-pressed:text-foreground dark:aria-pressed:bg-secondary focus-visible:outline-ring inline-flex min-h-8 flex-1 cursor-pointer touch-manipulation items-center justify-center rounded-md border border-transparent px-3 text-sm font-medium whitespace-nowrap transition-colors outline-none select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid aria-pressed:shadow-sm max-md:min-h-10"
      >
        {option.text}
      </button>
    ))}
  </div>
);
