"use client";

import { useQuery } from "@tanstack/react-query";

import { BillingReference } from "@workspace/billing";
import { useTranslation } from "@workspace/i18n";
import { RecordList } from "@workspace/ui-web/record-list";

import { billing } from "~/modules/billing/lib/api";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardHeader,
  SettingsCardTitle,
  SettingsCardDescription,
} from "~/modules/common/layout/dashboard/settings-card";

import { OrdersListItem } from "./orders-list-item";

export const OrdersList = ({
  referenceType,
  referenceId,
  canManage = true,
}: {
  referenceType: BillingReference;
  referenceId: string;
  /** They may open the billing portal (billing `update` and `delete`). */
  canManage?: boolean;
}) => {
  const { t } = useTranslation(["common", "billing"]);

  const summary = useQuery(billing.queries.summary.get(referenceId));

  const orders = summary.data?.flatMap((customer) => customer.orders) ?? [];

  if (!orders.length) {
    return null;
  }

  return (
    <SettingsCard>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("orders")}</SettingsCardTitle>

        <SettingsCardDescription>
          {t("settings.orders.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>

      <SettingsCardContent>
        <RecordList
          columns="minmax(0,2fr) minmax(0,1fr) minmax(0,1fr) auto"
          // The section's own line closes it.
          className="max-md:border-b-0"
        >
          {orders.map((order) => (
            <OrdersListItem
              key={order.id}
              order={order}
              referenceType={referenceType}
              referenceId={referenceId}
              canManage={canManage}
            />
          ))}
        </RecordList>
      </SettingsCardContent>
    </SettingsCard>
  );
};
