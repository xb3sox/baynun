"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { DEFAULT_TIME_ZONE } from "@workspace/shared/constants";
import { Button } from "@workspace/ui-web/button";
import { Field, FieldLabel } from "@workspace/ui-web/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardFooter,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { timeZoneIds, timeZoneLabel } from "~/modules/common/records/format";
import { organization } from "~/modules/organization/lib/api";

import { usePermission } from "../hooks/use-permission";
import { refreshAfterTimeZoneChange } from "./time-zone-refresh";

/** Workspace time zone (issue #213): the fallback for appointment times. */
export const EditTimeZone = ({
  organizationId,
}: {
  organizationId: string;
}) => {
  const { t, i18n } = useTranslation(["common", "organization"]);
  const permission = usePermission({ organization: ["update"] });
  const queryClient = useQueryClient();
  const query = organization.queries.timeZone(organizationId);
  const { data } = useQuery(query);
  const [selected, setSelected] = useState<string | null>(null);
  const current = data?.timeZone ?? DEFAULT_TIME_ZONE;
  const value = selected ?? current;

  const items = useMemo(
    () =>
      timeZoneIds(current).map((zone) => ({
        value: zone,
        label: timeZoneLabel(zone, i18n.language),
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
    onError: () => {
      toast.add({ title: t("common:error.general"), type: "error" });
    },
  });

  if (!data) return null;

  const hasUpdatePermission = permission.allowed;
  const isDenied = !permission.isLoading && !hasUpdatePermission;
  const isPending = update.isPending;

  return (
    <SettingsCard disabled={isDenied}>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("timeZone.edit.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("timeZone.edit.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent>
        <Field>
          <FieldLabel htmlFor="organization-edit-time-zone">
            {t("timeZone.edit.label")}
          </FieldLabel>
          <Select
            items={items}
            value={value}
            disabled={isDenied || isPending}
            onValueChange={(next) => {
              if (next) setSelected(next);
            }}
          >
            <SelectTrigger
              id="organization-edit-time-zone"
              className="w-full max-w-md"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start">
              {items.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  <bdi>{item.label}</bdi>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </SettingsCardContent>
      <SettingsCardFooter>
        {permission.isLoading ? (
          <Skeleton className="h-8 w-full" />
        ) : hasUpdatePermission ? (
          <>
            {t("timeZone.edit.info")}
            <Button
              type="button"
              size="sm"
              disabled={isPending || value === current}
              onClick={() =>
                update.mutate({ id: organizationId, timeZone: value })
              }
            >
              {isPending ? <Spinner className="size-4" /> : t("common:save")}
            </Button>
          </>
        ) : (
          t("timeZone.edit.missingPermission")
        )}
      </SettingsCardFooter>
    </SettingsCard>
  );
};
