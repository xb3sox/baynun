"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { config, useTranslation } from "@workspace/i18n";
import { Field, FieldLabel } from "@workspace/ui-web/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Switch } from "@workspace/ui-web/switch";
import { toast } from "@workspace/ui-web/toast";

import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardFooter,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { ownerAssistant } from "~/modules/overview/lib/assistant";

import type {
  ReportLocale,
  ReportSettings,
} from "~/modules/overview/lib/assistant";

const REPORT_LOCALES: readonly ReportLocale[] = ["ar", "en"];

const isReportLocale = (value: unknown): value is ReportLocale =>
  value === "ar" || value === "en";

/**
 * Issue #512: the caller's own weekly report email (owners and admins).
 * Members get 403 from the API and see nothing.
 */
export const EditWeeklyReport = ({
  organizationId,
}: {
  organizationId: string;
}) => {
  const { t } = useTranslation(["common", "organization"]);
  const queryClient = useQueryClient();
  const query = ownerAssistant.queries.reportSettings(organizationId);
  const { data } = useQuery(query);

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

  if (!data) return null;

  const fallback = isReportLocale(config.defaultLocale)
    ? config.defaultLocale
    : "ar";
  const locale = data.locale ?? fallback;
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
      <SettingsCardContent className="flex flex-col gap-4">
        <Field orientation="horizontal">
          <Switch
            aria-label={t("weeklyReport.edit.enabled")}
            id="organization-weekly-report"
            checked={data.enabled}
            disabled={update.isPending}
            onCheckedChange={(checked) =>
              save({ enabled: checked, locale: data.locale })
            }
          />
          <FieldLabel htmlFor="organization-weekly-report">
            {t("weeklyReport.edit.enabled")}
          </FieldLabel>
        </Field>
        <Field>
          <FieldLabel htmlFor="organization-weekly-report-locale">
            {t("weeklyReport.edit.language")}
          </FieldLabel>
          <Select
            items={items}
            value={locale}
            disabled={!data.enabled || update.isPending}
            onValueChange={(next) => {
              if (isReportLocale(next) && next !== locale) {
                save({ enabled: data.enabled, locale: next });
              }
            }}
          >
            <SelectTrigger
              id="organization-weekly-report-locale"
              className="w-full max-w-xs"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start">
              {items.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </SettingsCardContent>
      <SettingsCardFooter>{t("weeklyReport.edit.info")}</SettingsCardFooter>
    </SettingsCard>
  );
};
