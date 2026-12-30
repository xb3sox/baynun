"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { config, useTranslation } from "@workspace/i18n";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { SettingRow } from "@workspace/ui-web/setting-row";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Switch } from "@workspace/ui-web/switch";
import { toast } from "@workspace/ui-web/toast";

import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { ownerAssistant } from "~/modules/overview/lib/assistant";

import { usePermission } from "../hooks/use-permission";
import { useTwoFactorBlock } from "./use-two-factor-block";

import type {
  ReportLocale,
  ReportSettings,
} from "~/modules/overview/lib/assistant";

const REPORT_LOCALES: readonly ReportLocale[] = ["ar", "en"];
const SWITCH_ID = "organization-weekly-report";
const LOCALE_ID = "organization-weekly-report-locale";

const isReportLocale = (value: unknown): value is ReportLocale =>
  value === "ar" || value === "en";

/**
 * Issue #512: the caller's own weekly report email (owners and admins). The
 * API refuses members, so nothing is asked for them and nothing shows.
 */
export const EditWeeklyReport = ({
  organizationId,
}: {
  organizationId: string;
}) => {
  const { t } = useTranslation(["common", "organization"]);
  const { allowed } = usePermission({ organization: ["update"] });
  const isBlocked = useTwoFactorBlock(organizationId);
  const queryClient = useQueryClient();
  const query = ownerAssistant.queries.reportSettings(organizationId);
  const { data, isError, refetch } = useQuery({
    ...query,
    enabled: allowed && !isBlocked,
  });

  const update = useMutation({
    ...ownerAssistant.mutations.saveReportSettings,
    onSuccess: (saved) => {
      queryClient.setQueryData(query.queryKey, saved);
      toast.add({ title: t("weeklyReport.edit.success"), type: "success" });
    },
    onError: () => {
      toast.add({ title: t("common:error.general"), type: "error" });
    },
  });

  if (!data && (!allowed || isBlocked)) return null;

  const fallback = isReportLocale(config.defaultLocale)
    ? config.defaultLocale
    : "ar";
  const locale = data?.locale ?? fallback;
  const save = (settings: ReportSettings) =>
    update.mutate({ organizationId, settings });
  const items = REPORT_LOCALES.map((value) => ({
    value,
    label: t(`weeklyReport.edit.languages.${value}`),
  }));

  return (
    <SettingsCard>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("weeklyReport.edit.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("weeklyReport.edit.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent className={data ? "-my-3" : undefined}>
        {data ? (
          <>
            <SettingRow
              label={t("weeklyReport.edit.enabled")}
              htmlFor={SWITCH_ID}
              descriptionId={`${SWITCH_ID}-hint`}
              description={t("weeklyReport.edit.info")}
            >
              <Switch
                id={SWITCH_ID}
                aria-label={t("weeklyReport.edit.enabled")}
                aria-describedby={`${SWITCH_ID}-hint`}
                checked={data.enabled}
                disabled={update.isPending}
                onCheckedChange={(checked) =>
                  save({ enabled: checked, locale: data.locale })
                }
              />
            </SettingRow>
            {data.enabled ? (
              <SettingRow
                label={t("weeklyReport.edit.language")}
                htmlFor={LOCALE_ID}
              >
                <Select
                  items={items}
                  value={locale}
                  disabled={update.isPending}
                  onValueChange={(next) => {
                    if (isReportLocale(next) && next !== locale) {
                      save({ enabled: data.enabled, locale: next });
                    }
                  }}
                >
                  <SelectTrigger id={LOCALE_ID} className="w-36">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent align="end">
                    {items.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </SettingRow>
            ) : null}
          </>
        ) : isError ? (
          <LoadErrorRow
            title={t("settings.loadError")}
            retryLabel={t("common:tryAgain")}
            onRetry={() => void refetch()}
          />
        ) : (
          <Skeleton className="h-9 w-full" />
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
};
