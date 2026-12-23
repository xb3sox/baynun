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
import { Badge } from "@workspace/ui-web/badge";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";

import { FeaturesList } from "~/modules/billing/features-list";
import { billing } from "~/modules/billing/lib/api";
import { PortalLink } from "~/modules/billing/settings/portal/portal-link";
import { CancelSubscription } from "~/modules/billing/settings/subscriptions/cancel/cancel-subscription";
import { BillingPeriodProgress } from "~/modules/billing/subscriptions/billing-period-progress";

import type { BillingReference, Subscription } from "@workspace/billing";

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
    <div className="flex w-full items-center justify-between gap-2 rounded-lg text-sm">
      <span>{t("usage")}</span>
      {usage.isLoading ? (
        <Spinner className="size-4" />
      ) : (
        <span>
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
}: {
  subscription: Subscription;
  referenceId: string;
  referenceType: BillingReference;
}) => {
  const { t, i18n } = useTranslation(["common", "billing"]);

  const { plan, variant } = findPlanByVariantId(subscription.variantId);

  const name = plan?.name;
  const description = plan?.description;
  const statusKey = `subscription.status.${subscription.status
    .toLowerCase()
    .replaceAll(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())}`;

  return (
    <div className="flex flex-col gap-4 p-6">
      <div className="flex flex-col items-start justify-start gap-1">
        <div className="flex items-center justify-start gap-2">
          {isSubscriptionActive(subscription) ? (
            <Icons.BadgeCheck className="size-5" />
          ) : (
            <Icons.BadgeX className="size-5" />
          )}
          {name && (
            <span className="text-lg font-medium capitalize">
              {isKey(name, i18n, "billing") ? t(name) : name}
            </span>
          )}
          <Badge
            variant={
              subscription.status === SubscriptionStatus.ACTIVE
                ? "success"
                : subscription.status === SubscriptionStatus.TRIALING
                  ? "secondary"
                  : "destructive"
            }
          >
            {isKey(statusKey, i18n, "billing") ? t(statusKey) : statusKey}
          </Badge>
        </div>
        {description && (
          <p className="text-muted-foreground text-sm">
            {isKey(description, i18n, "billing") ? t(description) : description}
          </p>
        )}
      </div>
      <div className="flex flex-col gap-4">
        {plan?.id && <FeaturesList planId={plan.id} />}

        {isSubscriptionActive(subscription) && (
          <BillingPeriodProgress subscription={subscription} />
        )}
      </div>

      <PortalLink
        store={subscription.store}
        variantId={subscription.variantId}
        className="w-full gap-1"
        variant="outline"
        referenceId={referenceId}
        referenceType={referenceType}
      >
        <span>{t("manage")}</span>
        <Icons.ArrowUpRight className="size-4 rtl:-scale-x-100" />
      </PortalLink>

      {canOnlyCancelInFlow(subscription) && (
        <PortalLink
          store={subscription.store}
          cancelSubscriptionId={subscription.id}
          className="text-destructive w-full"
          variant="ghost"
          referenceId={referenceId}
          referenceType={referenceType}
        >
          {t("settings.cancel.action")}
        </PortalLink>
      )}

      {isSubscriptionActive(subscription) && (
        <CancelSubscription
          referenceId={referenceId}
          subscriptionId={subscription.id}
        />
      )}

      {variant?.type === BillingType.METERED && "meterId" in variant && (
        <Usage
          variant={variant}
          referenceId={referenceId}
          subscription={subscription}
        />
      )}
    </div>
  );
};
