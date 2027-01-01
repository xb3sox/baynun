"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { DEFAULT_TIME_ZONE } from "@workspace/shared/constants";
import { ComboboxSelect } from "@workspace/ui-web/combobox";
import { Field, FieldDescription, FieldError } from "@workspace/ui-web/field";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { toast } from "@workspace/ui-web/toast";

import { useUnsavedSection } from "~/modules/common/forms/unsaved";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { timeZoneIds, timeZoneLabel } from "~/modules/common/records/format";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { organization } from "~/modules/organization/lib/api";

import { usePermission } from "../hooks/use-permission";
import { refreshAfterTimeZoneChange } from "./time-zone-refresh";
import { useTwoFactorBlock } from "./use-two-factor-block";

const FIELD_ID = "organization-edit-time-zone";
const ABOUT_ID = `${FIELD_ID}-about`;
const DENIED_ID = `${FIELD_ID}-denied`;

/**
 * Workspace time zone (issue #213): the fallback for appointment times. A
 * field of the page's one Save, because it moves everyone's times.
 */
export const EditTimeZone = ({
  organizationId,
}: {
  organizationId: string;
}) => {
  const { t, i18n } = useTranslation(["common", "organization"]);
  const permission = usePermission({ organization: ["update"] });
  const isBlocked = useTwoFactorBlock(organizationId);
  const queryClient = useQueryClient();
  const { data, isError, refetch } = useQuery(
    organization.queries.timeZone(organizationId),
  );
  const [selected, setSelected] = useState<string | null>(null);
  const current = data?.timeZone ?? DEFAULT_TIME_ZONE;
  const value = selected ?? current;

  const options = useMemo(
    () =>
      timeZoneIds(current).map((zone) => ({
        value: zone,
        label: timeZoneLabel(zone, i18n.language),
        // The zone's own English name works in both languages.
        keywords: zone.replaceAll("_", " "),
      })),
    [current, i18n.language],
  );

  const update = useMutation({
    ...organization.mutations.updateTimeZone,
    onSuccess: async () => {
      await refreshAfterTimeZoneChange(queryClient, organizationId);
      setSelected(null);
      toast.add({ title: t("timeZone.edit.success"), type: "success" });
    },
    // The field says it: a toast would cover the Save button.
    onError: () => document.getElementById(FIELD_ID)?.focus(),
  });

  useUnsavedSection("time-zone", {
    isDirty: value !== current,
    save: async () => {
      await update.mutateAsync({ id: organizationId, timeZone: value });
    },
    reset: () => {
      setSelected(null);
      update.reset();
    },
  });

  if (!data && isBlocked) return null;

  const isDenied = !permission.isLoading && !permission.allowed;

  return (
    <SettingsCard disabled={isDenied}>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("timeZone.edit.title")}</SettingsCardTitle>
        <SettingsCardDescription id={ABOUT_ID}>
          {t("timeZone.edit.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>

      <SettingsCardContent>
        {data ? (
          <Field>
            <ComboboxSelect
              id={FIELD_ID}
              label={t("timeZone.edit.label")}
              options={options}
              value={value}
              onChange={(next) => {
                if (next) setSelected(next);
              }}
              placeholder={t("timeZone.edit.label")}
              searchLabel={t("timeZone.search")}
              emptyText={t("timeZone.noMatch")}
              describedBy={isDenied ? `${ABOUT_ID} ${DENIED_ID}` : ABOUT_ID}
              disabled={permission.isLoading || isDenied || update.isPending}
              className="max-w-md"
            />
            {update.isError ? (
              <FieldError>{t("settings.saveError")}</FieldError>
            ) : null}
            {isDenied ? (
              <FieldDescription id={DENIED_ID}>
                {t("timeZone.edit.missingPermission")}
              </FieldDescription>
            ) : null}
          </Field>
        ) : isError ? (
          <LoadErrorRow
            title={t("settings.loadError")}
            retryLabel={t("common:tryAgain")}
            onRetry={() => void refetch()}
          />
        ) : (
          <Skeleton className="h-9 max-w-md max-md:h-11" />
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
};
