"use client";

import { useTranslation } from "@workspace/i18n";
import { Progress, ProgressLabel } from "@workspace/ui-web/progress";

import { formatBytes } from "~/modules/agents/lib/knowledge";
import { formatSar } from "~/modules/billing/invoices/format";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { formatCount } from "~/modules/overview/lib/format";

export interface WorkspaceUsage {
  readonly agentsCount: number;
  readonly monthlyMessagesUsed: number;
  readonly storageBytesUsed: number;
  /** Unexpired purchased credits (#412): they extend the monthly allowance. */
  readonly activeCredits: number;
  /** Purchased credits not yet spent this period (#413). */
  readonly creditsRemaining: number;
  /**
   * This month's WhatsApp template fees in halalas (#413); null (hidden)
   * until the owner passes the fees through to workspaces.
   */
  readonly whatsappFees?: {
    readonly messages: number;
    readonly amount: number;
  } | null;
}

export interface WorkspaceLimits {
  readonly maxAgents: number;
  readonly maxMonthlyMessages: number;
  readonly maxStorageBytes: number;
}

/**
 * Usage against the limits the API enforces (from `/billing/entitlements`,
 * read on the server). No plan names or prices: those are not decided yet.
 */
export const UsageMeters = ({
  usage,
  limits,
}: {
  usage: WorkspaceUsage;
  limits: WorkspaceLimits;
}) => {
  const { t, i18n } = useTranslation("billing");
  const locale = i18n.language;

  const meters = [
    {
      id: "messages",
      label: t("settings.usage.messages"),
      used: usage.monthlyMessagesUsed,
      limit: limits.maxMonthlyMessages + usage.activeCredits,
      format: (value: number) => formatCount(value, locale),
    },
    {
      id: "agents",
      label: t("settings.usage.agents"),
      used: usage.agentsCount,
      limit: limits.maxAgents,
      format: (value: number) => formatCount(value, locale),
    },
    {
      id: "storage",
      label: t("settings.usage.storage"),
      used: usage.storageBytesUsed,
      limit: limits.maxStorageBytes,
      format: (value: number) => formatBytes(value, locale),
    },
  ];

  return (
    <SettingsCard data-testid="billing-usage">
      <SettingsCardHeader>
        <SettingsCardTitle>{t("settings.usage.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("settings.usage.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>

      <SettingsCardContent className="grid max-w-lg gap-5">
        {meters.map((meter) => {
          const text = t("settings.usage.value", {
            used: meter.format(meter.used),
            limit: meter.format(meter.limit),
          });
          return (
            <Progress
              key={meter.id}
              aria-label={meter.label}
              value={Math.min(meter.used, meter.limit)}
              max={meter.limit}
              getAriaValueText={() => text}
              className="gap-2"
            >
              <ProgressLabel>{meter.label}</ProgressLabel>
              <span
                aria-hidden
                className="text-muted-foreground ms-auto text-sm tabular-nums"
              >
                {text}
              </span>
            </Progress>
          );
        })}
        <dl className="grid gap-2 text-sm">
          <div className="flex items-center gap-2">
            <dt className="font-medium">
              {t("settings.usage.creditsRemaining")}
            </dt>
            <dd
              className="text-muted-foreground ms-auto tabular-nums"
              data-testid="billing-credits-remaining"
            >
              {formatCount(usage.creditsRemaining, locale)}
            </dd>
          </div>
          {usage.whatsappFees && (
            <div className="flex items-center gap-2">
              <dt className="font-medium">
                {t("settings.usage.whatsappFees")}
              </dt>
              <dd
                className="text-muted-foreground ms-auto tabular-nums"
                data-testid="billing-whatsapp-fees"
              >
                {t("settings.usage.whatsappFeesValue", {
                  count: usage.whatsappFees.messages,
                  messages: formatCount(usage.whatsappFees.messages, locale),
                  amount: formatSar(usage.whatsappFees.amount),
                })}
              </dd>
            </div>
          )}
        </dl>
      </SettingsCardContent>
    </SettingsCard>
  );
};
