"use client";

import { reachedThreshold } from "@workspace/billing";
import { formatDate, useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";
import { Progress, ProgressLabel } from "@workspace/ui-web/progress";

import { formatSar } from "~/modules/billing/invoices/format";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { formatCount } from "~/modules/overview/lib/format";

import { ReloadLine } from "./reload-line";

export interface WorkspaceUsage {
  readonly agentsCount: number;
  readonly monthlyMessagesUsed: number;
  readonly monthlyConversationsUsed: number;
  /** Null while purchased credits lift the conversation limit. */
  readonly conversationLimit: number | null;
  /** ISO time both monthly limits start again (a UTC month start). */
  readonly resetsAt: string;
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

interface Meter {
  readonly id: string;
  readonly label: string;
  readonly used: number;
  readonly limit: number | null;
  readonly format: (value: number) => string;
  /** Shown from 90% of the limit: what will stop. */
  readonly near?: string;
  /** Shown once the limit is reached: what stops, and until when. */
  readonly reached?: string;
}

/** In place of the meters when the usage could not be read. */
export const UsageUnavailable = () => {
  const { t } = useTranslation("billing");
  return <ReloadLine text={t("settings.usage.unavailable")} />;
};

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

  const resetsOn = formatDate(usage.resetsAt, locale, "UTC");

  const meters: Meter[] = [
    {
      id: "messages",
      label: t("settings.usage.messages"),
      used: usage.monthlyMessagesUsed,
      limit: limits.maxMonthlyMessages + usage.activeCredits,
      format: (value) => formatCount(value, locale),
      near: t("settings.usage.messagesNear"),
      reached: t("settings.usage.messagesReached", { date: resetsOn }),
    },
    {
      id: "conversations",
      label: t("settings.usage.conversations"),
      used: usage.monthlyConversationsUsed,
      limit: usage.conversationLimit,
      format: (value) => formatCount(value, locale),
      near: t("settings.usage.conversationsNear"),
      reached: t("settings.usage.conversationsReached", { date: resetsOn }),
    },
    {
      id: "agents",
      label: t("settings.usage.agents"),
      used: usage.agentsCount,
      limit: limits.maxAgents,
      format: (value) => formatCount(value, locale),
    },
    {
      id: "storage",
      label: t("settings.usage.storage"),
      used: usage.storageBytesUsed,
      limit: limits.maxStorageBytes,
      format: storageFormat(limits.maxStorageBytes, locale),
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

      <SettingsCardContent className="flex flex-col gap-6">
        <div className="grid items-start gap-x-10 gap-y-6 sm:grid-cols-2">
          {meters.map((meter) => (
            <UsageMeter key={meter.id} meter={meter} />
          ))}
        </div>
        <dl className="flex flex-col gap-3 text-sm">
          <div className="flex items-center justify-between gap-4">
            <dt className="font-medium">
              {t("settings.usage.creditsRemaining")}
            </dt>
            <dd
              className="text-muted-foreground tabular-nums"
              data-testid="billing-credits-remaining"
            >
              {formatCount(usage.creditsRemaining, locale)}
            </dd>
          </div>
          {usage.whatsappFees && (
            <div className="flex items-center justify-between gap-4">
              <dt className="font-medium">
                {t("settings.usage.whatsappFees")}
              </dt>
              <dd
                className="text-muted-foreground text-end tabular-nums"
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

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** Used and limit in one unit, the limit's: "0 MB of 25 MB". */
export const storageFormat = (limit: number, locale: string) => {
  const [size, unit] = limit < GB ? [MB, "megabyte"] : [GB, "gigabyte"];
  const format = new Intl.NumberFormat(locale, {
    style: "unit",
    unit,
    // The short Arabic form of megabyte is initials that few people read.
    unitDisplay: locale.startsWith("ar") ? "long" : "short",
    maximumFractionDigits: 1,
    numberingSystem: "latn",
  });
  return (bytes: number) => format.format(bytes / size);
};

const UsageMeter = ({ meter }: { meter: Meter }) => {
  const { t } = useTranslation("billing");
  const { id, label, used, limit, format, near, reached } = meter;
  const testId = `billing-usage-${id}`;

  if (limit === null) {
    return (
      <div className="grid gap-1 text-sm" data-testid={testId}>
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium">{label}</span>
          <span className="text-muted-foreground tabular-nums">
            {format(used)}
          </span>
        </div>
        <p className="text-muted-foreground">
          {t("settings.usage.conversationsNoLimit")}
        </p>
      </div>
    );
  }

  const text = t("settings.usage.value", {
    used: format(used),
    limit: format(limit),
  });
  // The replies stop here, so the bar says it too, next to its words.
  const isStopped = reached !== undefined && used >= limit;
  const note = isStopped
    ? reached
    : reachedThreshold(used, limit)
      ? near
      : undefined;
  return (
    <div className="grid gap-2" data-testid={testId}>
      <Progress
        aria-label={label}
        value={Math.min(used, limit)}
        max={limit}
        getAriaValueText={() => text}
        className={cn(
          "gap-2 [&_[data-slot=progress-track]]:h-1.5",
          isStopped &&
            "[&_[data-slot=progress-indicator]]:bg-destructive [&_[data-slot=progress-track]]:bg-destructive/20",
        )}
      >
        <ProgressLabel className="leading-normal">{label}</ProgressLabel>
        <span
          aria-hidden
          className="text-muted-foreground ms-auto text-sm tabular-nums"
        >
          {text}
        </span>
      </Progress>
      {note && (
        <p className="flex items-start gap-1.5 text-sm text-pretty">
          <Icons.TriangleAlert
            aria-hidden
            className={cn(
              "mt-0.5 size-4 shrink-0",
              isStopped ? "text-destructive" : "text-warning",
            )}
          />
          {note}
        </p>
      )}
    </div>
  );
};
