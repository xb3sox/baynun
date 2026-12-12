"use client";

import { BillingPlan, getPlanEntitlements } from "@workspace/billing";
import { useTranslation } from "@workspace/i18n";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";

const BYTES_PER_MB = 1024 * 1024;

/**
 * No paid plan yet: the Empty pattern (#292) with what the API enforces
 * today, the limits from the entitlements (the fallback for any workspace
 * without a purchase). The plan picker, where shown, follows it.
 */
export const BillingEmpty = () => {
  const { t } = useTranslation("billing");
  const limits = getPlanEntitlements(BillingPlan.FREE);

  const items = [
    t("settings.notEnabled.agents", { count: limits.maxAgents }),
    t("settings.notEnabled.messages", { count: limits.maxMonthlyMessages }),
    t("settings.notEnabled.sources", { count: limits.maxSourcesPerAgent }),
    t("settings.notEnabled.storage", {
      count: Math.round(limits.maxStorageBytes / BYTES_PER_MB),
    }),
  ];

  return (
    <EmptyState
      data-testid="billing-empty"
      icon={<Icons.CreditCard />}
      title={t("settings.notEnabled.title")}
      description={t("settings.notEnabled.description")}
      className="w-full"
    >
      <ul
        aria-label={t("settings.notEnabled.limitsTitle")}
        className="grid gap-x-6 gap-y-2 text-start sm:grid-cols-2"
      >
        {items.map((item) => (
          <li key={item} className="flex items-center gap-2 text-sm">
            <Icons.Check aria-hidden className="text-success size-4 shrink-0" />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </EmptyState>
  );
};
