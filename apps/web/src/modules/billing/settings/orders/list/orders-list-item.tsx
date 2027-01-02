"use client";

import {
  config as billingConfig,
  findPlanByVariantId,
  PaymentStatus,
} from "@workspace/billing";
import { formatDate, isKey, useTranslation } from "@workspace/i18n";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordActions,
  RecordCell,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { PortalLink } from "~/modules/billing/settings/portal/portal-link";
import { formatCount } from "~/modules/overview/lib/format";

import type { BillingReference, Order } from "@workspace/billing";
import type { StatusDotTone } from "@workspace/ui-web/status-dot";

const STATUS_TONES: Partial<Record<PaymentStatus, StatusDotTone>> = {
  [PaymentStatus.SUCCEEDED]: "success",
  [PaymentStatus.FAILED]: "danger",
};

export const OrdersListItem = ({
  order,
  referenceId,
  referenceType,
  canManage,
}: {
  order: Order;
  referenceId: string;
  referenceType: BillingReference;
  canManage: boolean;
}) => {
  const { t, i18n } = useTranslation(["common", "billing"]);
  const { plan } = findPlanByVariantId(order.variantId);

  const pack = billingConfig.topUpPacks.find(
    ({ id }) => id === order.variantId,
  );

  const name = plan
    ? isKey(plan.name, i18n, "billing")
      ? t(plan.name)
      : plan.name
    : pack
      ? t("settings.topUp.credits", {
          credits: formatCount(pack.credits, i18n.language),
        })
      : null;

  return (
    <RecordRow>
      <span className="min-w-0 truncate font-medium">
        {name ?? <bdi dir="ltr">{order.variantId}</bdi>}
      </span>
      <RecordCell phone="below">
        <StatusDot tone={STATUS_TONES[order.status]} className="max-md:text-xs">
          {t(`order.status.${order.status}`)}
        </StatusDot>
      </RecordCell>
      <RecordCell phone="below" className="tabular-nums">
        {formatDate(order.createdAt, i18n.language)}
      </RecordCell>
      {canManage && (
        <RecordActions className="max-md:row-span-3 max-md:me-0">
          <PortalLink
            store={order.store}
            variantId={order.variantId}
            variant="outline"
            size="sm"
            referenceId={referenceId}
            referenceType={referenceType}
          >
            <span>{t("order.cta")}</span>
            <Icons.ArrowUpRight className="size-4 rtl:-scale-x-100" />
          </PortalLink>
        </RecordActions>
      )}
    </RecordRow>
  );
};
