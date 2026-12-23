"use client";

import { BillingPlan, getPlanEntitlements } from "@workspace/billing";
import { useTranslation } from "@workspace/i18n";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";

const BYTES_PER_MB = 1024 * 1024;

interface BillingEmptyProps {
  readonly workspace?: {
    limits: Pick<
      ReturnType<typeof getPlanEntitlements>,
      | "maxAgents"
      | "maxMonthlyMessages"
      | "maxStorageBytes"
      | "maxSourcesPerAgent"
    >;
    trial: { isActive: boolean; endsAt: string } | null;
  } | null;
}

export const BillingEmpty = ({ workspace }: BillingEmptyProps) => {
  const { t, i18n } = useTranslation("billing");
  if (workspace === null) {
    return (
      <p role="status" className="text-muted-foreground text-sm">
        {t("settings.notEnabled.unavailable")}
      </p>
    );
  }
  const free = getPlanEntitlements(BillingPlan.FREE);
  const limits = workspace?.limits ?? free;
  const trial = workspace?.trial;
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
      title={
        trial?.isActive
          ? t("settings.notEnabled.trialTitle")
          : t("settings.notEnabled.title")
      }
      description={
        trial?.isActive
          ? t("settings.notEnabled.trialEnd", {
              date: new Intl.DateTimeFormat(i18n.language, {
                dateStyle: "long",
                timeZone: "Asia/Riyadh",
                calendar: "gregory",
                numberingSystem: "latn",
              }).format(new Date(trial.endsAt)),
              credits: free.maxMonthlyMessages,
            })
          : t("settings.notEnabled.description")
      }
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
