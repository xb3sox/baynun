"use client";

import { useQuery } from "@tanstack/react-query";

import {
  BillingConfigVariant,
  BillingType,
  findPlanByVariantId,
  SubscriptionStatus,
  isSubscriptionActive,
} from "@workspace/billing";
import { isKey, useTranslation } from "@workspace/i18n";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { FeaturesList } from "~/modules/billing/features-list";
import { billing } from "~/modules/billing/lib/api";
import { PortalLink } from "~/modules/billing/settings/portal/portal-link";
import { CancelSubscription } from "~/modules/billing/settings/subscriptions/cancel/cancel-subscription";
import { BillingPeriodProgress } from "~/modules/billing/subscriptions/billing-period-progress";

import type { BillingReference, Subscription } from "@workspace/billing";
import type { StatusDotTone } from "@workspace/ui-web/status-dot";

/** Every other state means the plan does not run. */
const STATUS_TONES: Partial<Record<SubscriptionStatus, StatusDotTone>> = {
  [SubscriptionStatus.ACTIVE]: "success",
  [SubscriptionStatus.TRIALING]: "info",
  [SubscriptionStatus.PAST_DUE]: "warning",
  [SubscriptionStatus.CANCELED]: "neutral",
  [SubscriptionStatus.PAUSED]: "neutral",
};

const Usage = ({
  variant,
  subscription,
  referenceId,
}: {
  variant: Extract<BillingConfigVariant, { type: "metered" }>;
  subscription: Subscription;
  referenceId: string;
}) => {
  const { t, i18n } = useTranslation("common");
  const usage = useQuery(
    billing.queries.usage.getByMeterId(variant.meterId, {
      referenceId,
      start: new Date(
        subscription.trialStartsAt ?? subscription.periodStartsAt,
      ).toISOString(),
      end: new Date(
        subscription.trialEndsAt ?? subscription.periodEndsAt,
      ).toISOString(),
    }),
  );

  const unit = variant.unit;
  const total = usage.data?.usage ?? 0;

  const value = new Intl.NumberFormat(i18n.language, {
    numberingSystem: "latn",
    style: "decimal",
    maximumFractionDigits: 0,
  }).format(total);

  return (
    <div className="flex w-full items-center justify-between gap-4 text-sm">
      <span className="font-medium">{t("usage")}</span>
      {usage.isLoading ? (
        <Spinner className="size-4" />
      ) : (
        <span className="text-muted-foreground tabular-nums">
          {value}{" "}
          {isKey(unit, i18n, "common", { count: total })
            ? t(unit, { count: total })
            : unit}
        </span>
      )}
    </div>
  );
};

/**
 * Stripe's portal may offer only payment for these, so they get a link to its
 * cancel page. Manage stays the way to pay.
 */
const canOnlyCancelInFlow = ({ store, status }: Subscription) =>
  store === "stripe" &&
  (status === SubscriptionStatus.PAST_DUE ||
    status === SubscriptionStatus.UNPAID);

export const SubscriptionsListItem = ({
  subscription,
  referenceId,
  referenceType,
  canManage = true,
}: {
  subscription: Subscription;
  referenceId: string;
  referenceType: BillingReference;
  /** They may change or cancel the plan (billing `update` and `delete`). */
  canManage?: boolean;
}) => {
  const { t, i18n } = useTranslation(["common", "billing"]);

  const { plan, variant } = findPlanByVariantId(subscription.variantId);

  const name = plan?.name;
  const statusKey = `subscription.status.${subscription.status
    .toLowerCase()
    .replaceAll(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())}`;

  return (
    <div className="flex flex-col gap-5 py-5 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-3">
        <div className="me-auto flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
          {name && (
            <span className="text-lg font-semibold">
              {isKey(name, i18n, "billing") ? t(name) : name}
            </span>
          )}
          <StatusDot tone={STATUS_TONES[subscription.status] ?? "danger"}>
            {isKey(statusKey, i18n, "billing") ? t(statusKey) : statusKey}
          </StatusDot>
        </div>

        {canManage && (
          <PortalLink
            store={subscription.store}
            variantId={subscription.variantId}
            variant="outline"
            referenceId={referenceId}
            referenceType={referenceType}
          >
            <span>{t("manage")}</span>
            <Icons.ArrowUpRight className="size-4 rtl:-scale-x-100" />
          </PortalLink>
        )}

        {canManage && canOnlyCancelInFlow(subscription) && (
          <PortalLink
            store={subscription.store}
            cancelSubscriptionId={subscription.id}
            className="text-destructive hover:text-destructive max-sm:-ms-3 max-sm:basis-full max-sm:justify-start"
            variant="ghost"
            referenceId={referenceId}
            referenceType={referenceType}
          >
            {t("settings.cancel.action")}
          </PortalLink>
        )}

        {canManage && isSubscriptionActive(subscription) && (
          <CancelSubscription
            referenceId={referenceId}
            subscriptionId={subscription.id}
          />
        )}
      </div>

      {isSubscriptionActive(subscription) && (
        <BillingPeriodProgress subscription={subscription} />
      )}

      {variant?.type === BillingType.METERED && "meterId" in variant && (
        <Usage
          variant={variant}
          referenceId={referenceId}
          subscription={subscription}
        />
      )}

      {/* What an ended plan had is no help. */}
      {plan?.id && subscription.status !== SubscriptionStatus.CANCELED && (
        <FeaturesList planId={plan.id} />
      )}
    </div>
  );
};
