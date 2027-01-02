"use client";

import { useQuery } from "@tanstack/react-query";

import { BillingReference } from "@workspace/billing";
import { useTranslation } from "@workspace/i18n";

import { billing } from "~/modules/billing/lib/api";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";

import { SubscriptionsListItem } from "./subscriptions-list-item";

export const SubscriptionsList = ({
  referenceId,
  referenceType,
  canManage = true,
}: {
  referenceId: string;
  referenceType: BillingReference;
  /** They may change or cancel the plan (billing `update` and `delete`). */
  canManage?: boolean;
}) => {
  const { t } = useTranslation("billing");

  const summary = useQuery(billing.queries.summary.get(referenceId));

  const subscriptions =
    summary.data?.flatMap((customer) => customer.subscriptions) ?? [];

  if (!subscriptions.length) {
    return null;
  }

  return (
    <SettingsCard>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("settings.yourPlan.title")}</SettingsCardTitle>
      </SettingsCardHeader>

      <SettingsCardContent className="divide-y">
        {subscriptions.map((subscription) => (
          <SubscriptionsListItem
            key={subscription.id}
            subscription={subscription}
            referenceId={referenceId}
            referenceType={referenceType}
            canManage={canManage}
          />
        ))}
      </SettingsCardContent>
      {!canManage && (
        <p className="text-muted-foreground text-sm">
          {t("settings.access.change")}
        </p>
      )}
    </SettingsCard>
  );
};
