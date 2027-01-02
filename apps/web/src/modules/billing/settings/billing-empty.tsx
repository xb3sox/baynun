"use client";

import { BillingPlan, getPlanEntitlements } from "@workspace/billing";
import { useTranslation } from "@workspace/i18n";

import { CheckItem } from "~/modules/billing/features-list";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { formatCount } from "~/modules/overview/lib/format";

import { ReloadLine } from "./reload-line";
import { storageFormat } from "./usage-meters";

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
  /** Who can choose a plan, for a member who cannot. */
  readonly note?: string;
}

/** What a workspace without a subscription has today: plain lines, no box. */
export const BillingEmpty = ({ workspace, note }: BillingEmptyProps) => {
  const { t, i18n } = useTranslation("billing");
  if (workspace === null) {
    return <ReloadLine text={t("settings.notEnabled.unavailable")} />;
  }
  const free = getPlanEntitlements(BillingPlan.FREE);
  const limits = workspace?.limits ?? free;
  const trial = workspace?.trial;
  /** `count` picks the word, `value` is what people read. */
  const counted = (count: number) => ({
    count,
    value: formatCount(count, i18n.language),
  });
  const sources = t(
    "settings.notEnabled.sources",
    counted(limits.maxSourcesPerAgent),
  );
  // On the free plan, Usage below says the other three.
  const items = trial?.isActive
    ? [
        t("settings.notEnabled.agents", counted(limits.maxAgents)),
        t("settings.notEnabled.messages", counted(limits.maxMonthlyMessages)),
        sources,
        t("settings.notEnabled.storage", {
          size: storageFormat(
            limits.maxStorageBytes,
            i18n.language,
          )(limits.maxStorageBytes),
        }),
      ]
    : [sources];

  return (
    <SettingsCard data-testid="billing-empty">
      <SettingsCardHeader>
        <SettingsCardTitle className={trial?.isActive ? undefined : "text-lg"}>
          {trial?.isActive
            ? t("settings.notEnabled.trialTitle")
            : t("settings.notEnabled.freeTitle")}
        </SettingsCardTitle>
        <SettingsCardDescription>
          {trial?.isActive
            ? t("settings.notEnabled.trialEnd", {
                date: new Intl.DateTimeFormat(i18n.language, {
                  dateStyle: "long",
                  timeZone: "Asia/Riyadh",
                  calendar: "gregory",
                  numberingSystem: "latn",
                }).format(new Date(trial.endsAt)),
                ...counted(free.maxMonthlyMessages),
              })
            : t("settings.notEnabled.title")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent className="flex flex-col gap-3 text-sm">
        <ul
          aria-label={t("settings.notEnabled.limitsTitle")}
          className="grid gap-x-10 gap-y-2 sm:grid-cols-2"
        >
          {items.map((item) => (
            <CheckItem key={item}>{item}</CheckItem>
          ))}
        </ul>
        {note ? <p className="text-muted-foreground">{note}</p> : null}
      </SettingsCardContent>
    </SettingsCard>
  );
};
