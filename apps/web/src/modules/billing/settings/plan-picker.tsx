"use client";

import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { isAPIError } from "@workspace/api/utils";
import { Currency } from "@workspace/billing";
import { isKey, useTranslation } from "@workspace/i18n";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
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

import type { BillingPlan } from "@workspace/billing";
import type { PricingPlan } from "~/modules/billing/pricing/plans";

/** Refusals that tell the customer what to do; others stay general. */
const REFUSAL_CODES: ReadonlySet<string> = new Set([
  "billing:error.subscriptionAlreadyActive",
  "billing:error.refundedSubscriptionRenews",
]);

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
}

/**
 * Paid plans with a monthly / yearly switch (#590), for owners and admins
 * (the page checks billing `create`, as the checkout API does). Prices come
 * from the billing config: before VAT, with VAT, and the Founding-50 price
 * while the offer is open and sales starts plans (checkout does not apply
 * it, so it is never shown next to a checkout button). Choosing a plan opens
 * the provider's hosted checkout (Stripe, #839); while paid checkout is off
 * it links to sales instead.
 */
export const PlanPicker = ({
  plans: allPlans,
  defaultCurrency = Currency.SAR,
  referenceId,
  canCheckout,
  isFoundingOpen,
  currentPlanId,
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
  const isUsd = currency === Currency.USD;
  const plans = allPlans.filter(
    (plan) => plan.currency.toLowerCase() === currency,
  );
  const current = plans.find((plan) => plan.id === currentPlanId);
  const isUpgrade = currentPlanId !== undefined;
  const isCheckout = canCheckout && !isUpgrade;
  const paid = plans.filter(
    (plan) => plan.monthly > 0 && plan.monthly > (current?.monthly ?? 0),
  );
  const freeMonths = Math.max(0, ...paid.map(freeMonthsPerYear));
  const isYear = period === BillingPeriod.YEAR;
  // A plan without a yearly variant is not offered yearly.
  const shown = isYear ? paid.filter((plan) => plan.variantIds.year) : paid;

  const checkout = useMutation({
    ...billing.mutations.checkout.create,
    onSuccess: ({ url }) => {
      if (!url) {
        toast.add({ title: t("error.checkout"), type: "error" });
        return;
      }
      router.push(url);
    },
    onError: ({ cause }) => {
      const code = isAPIError(cause) ? cause.code : undefined;
      toast.add({
        title:
          code && REFUSAL_CODES.has(code) && isKey(code, i18n, "billing")
            ? t(code)
            : t("error.checkout"),
        type: "error",
      });
    },
  });

  const handleChoose = (variantId: string) => {
    const back = window.location.href;
    checkout.mutate({
      json: {
        variant: { id: variantId },
        referenceId,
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
        <div className="flex flex-wrap gap-2">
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

        <ul className="grid gap-3 sm:grid-cols-2">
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
            const name = isKey(plan.name, i18n, "billing")
              ? t(plan.name)
              : plan.name;
            const isChoosing =
              checkout.isPending &&
              checkout.variables.json.variant.id === variantId;
            return (
              <li
                key={plan.id}
                data-testid="billing-plan"
                className="flex flex-col gap-2 rounded-lg border p-4"
              >
                <span className="text-sm font-medium">{name}</span>
                <span className="text-lg font-semibold tabular-nums">
                  {t(priceKey, {
                    amount: formatSar(price.net),
                  })}
                </span>
                {price.withVat !== null && (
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
                <div className="mt-2">
                  {isCheckout ? (
                    <Button
                      size="sm"
                      aria-label={t("settings.plans.chooseLabel", {
                        plan: name,
                      })}
                      disabled={checkout.isPending}
                      onClick={() => handleChoose(variantId)}
                    >
                      {isChoosing ? (
                        <Spinner className="size-4" />
                      ) : (
                        t("settings.plans.choose")
                      )}
                    </Button>
                  ) : (
                    <TurboLink
                      href={pathsConfig.marketing.contact}
                      className={buttonVariants({
                        size: "sm",
                        variant: "outline",
                      })}
                    >
                      {t("settings.plans.talkToUs")}
                    </TurboLink>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </SettingsCardContent>
    </SettingsCard>
  );
};

interface ToggleGroupProps<Value extends string> {
  readonly label: string;
  readonly options: readonly { readonly value: Value; readonly text: string }[];
  readonly value: Value;
  readonly onChange: (value: Value) => void;
}

/** A pill switch: one pressed button per option. */
const ToggleGroup = <Value extends string>({
  label,
  options,
  value,
  onChange,
}: ToggleGroupProps<Value>) => (
  <div
    role="group"
    aria-label={label}
    className="bg-muted flex w-fit gap-1 rounded-full p-1"
  >
    {options.map((option) => (
      <button
        key={option.value}
        type="button"
        aria-pressed={value === option.value}
        onClick={() => onChange(option.value)}
        className="text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground focus-visible:ring-ring rounded-full px-4 py-1.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none aria-pressed:shadow-sm"
      >
        {option.text}
      </button>
    ))}
  </div>
);
