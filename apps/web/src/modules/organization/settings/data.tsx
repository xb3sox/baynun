"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { ConfirmAction } from "~/modules/channels/components/confirm-action";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardFooter,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { saveBlob } from "~/modules/common/save-blob";
import { TurboLink } from "~/modules/common/turbo-link";

import { useActiveOrganization } from "../hooks/use-active-organization";
import {
  privacy,
  privacyAccess,
  privacyErrorKey,
  RETENTION_OPTIONS,
  shortensRetention,
} from "../lib/privacy";

import type { RetentionChoice } from "../lib/privacy";

/**
 * Settings → Data & privacy (issue #76): the owner downloads the workspace
 * export and sets the conversation retention window; everyone sees where
 * contact and workspace erase live. Controls the role may not use are
 * disabled with the reason, matching the privacy API's checks.
 */
export function DataPrivacySettings({
  organizationId,
  organizationSlug,
}: {
  organizationId: string;
  organizationSlug: string;
}) {
  const { activeMember, isMemberLoading } = useActiveOrganization();
  const access = privacyAccess(isMemberLoading ? null : activeMember?.role);

  return (
    <>
      <ExportData
        organizationId={organizationId}
        isLoading={isMemberLoading}
        canExport={access.canExport}
      />
      <RetentionSetting
        organizationId={organizationId}
        isLoading={isMemberLoading}
        canChange={access.canChangeRetention}
      />
      <ErasureRequests organizationSlug={organizationSlug} />
    </>
  );
}

function ExportData({
  organizationId,
  isLoading,
  canExport,
}: {
  organizationId: string;
  isLoading: boolean;
  canExport: boolean;
}) {
  const { t } = useTranslation("organization");
  const exportData = useMutation({
    ...privacy.mutations.exportWorkspace,
    onSuccess: ({ blob, filename }) => {
      saveBlob(blob, filename);
      toast.add({ title: t("privacy.export.done"), type: "success" });
    },
  });

  return (
    <SettingsCard disabled={!isLoading && !canExport}>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("privacy.export.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("privacy.export.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent className="flex flex-col gap-3 text-sm">
        <details>
          <summary className="cursor-pointer py-2 font-medium">
            {t("privacy.export.scope")}
          </summary>
          <p>{t("privacy.export.includes")}</p>
          <p className="text-muted-foreground">
            {t("privacy.export.excludes")}
          </p>
        </details>
        {exportData.error ? (
          <Alert variant="destructive">
            <Icons.AlertTriangle aria-hidden />
            <AlertTitle>{t("privacy.export.failed")}</AlertTitle>
            <AlertDescription>
              {t(`privacy.errors.${privacyErrorKey(exportData.error)}`)}
            </AlertDescription>
          </Alert>
        ) : null}
        <div>
          <ConfirmAction
            trigger={
              <Button size="sm" disabled={!canExport || exportData.isPending}>
                {exportData.isPending ? (
                  <Spinner />
                ) : (
                  <Icons.Download aria-hidden />
                )}
                {exportData.isPending
                  ? t("privacy.export.preparing")
                  : t("privacy.export.cta")}
              </Button>
            }
            title={t("privacy.export.confirmTitle")}
            description={t("privacy.export.confirmBody")}
            confirmLabel={t("privacy.export.confirm")}
            pending={exportData.isPending || !canExport}
            onConfirm={() => exportData.mutate({ organizationId })}
          />
        </div>
      </SettingsCardContent>
      <SettingsCardFooter>
        {isLoading ? (
          <Skeleton className="h-5 w-full" />
        ) : canExport ? (
          t("privacy.export.info")
        ) : (
          t("privacy.export.ownerOnly")
        )}
      </SettingsCardFooter>
    </SettingsCard>
  );
}

type RetentionValue = "off" | `${Exclude<RetentionChoice, null>}`;

const toValue = (choice: RetentionChoice): RetentionValue =>
  choice === null ? "off" : `${choice}`;

function RetentionSetting({
  organizationId,
  isLoading,
  canChange,
}: {
  organizationId: string;
  isLoading: boolean;
  canChange: boolean;
}) {
  const { t } = useTranslation("organization");
  const queryClient = useQueryClient();
  const groupName = useId();
  const warningId = useId();
  const query = privacy.queries.retention(organizationId);
  const retention = useQuery(query);
  // Undefined until the owner picks something other than the saved window.
  const [selected, setSelected] = useState<RetentionChoice | undefined>();

  const update = useMutation({
    ...privacy.mutations.updateRetention,
    onSuccess: ({ retentionDays }) => {
      queryClient.setQueryData(query.queryKey, { retentionDays });
      setSelected(undefined);
      toast.add({ title: t("privacy.retention.saved"), type: "success" });
    },
  });

  const current = retention.data?.retentionDays ?? null;
  const choice = selected === undefined ? current : selected;
  const isDirty = retention.isSuccess && choice !== current;
  const willDelete = isDirty && shortensRetention(current, choice);
  const canSave = canChange && isDirty && !update.isPending;
  const save = () => update.mutate({ organizationId, retentionDays: choice });

  return (
    <SettingsCard disabled={!isLoading && !canChange}>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("privacy.retention.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("privacy.retention.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent className="flex flex-col gap-4">
        {retention.isPending ? (
          <Skeleton className="h-28 w-full" />
        ) : retention.isError ? (
          <Alert variant="destructive">
            <Icons.AlertTriangle aria-hidden />
            <AlertTitle>{t("privacy.retention.loadError")}</AlertTitle>
            <AlertDescription>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void retention.refetch()}
              >
                {t("privacy.retry")}
              </Button>
            </AlertDescription>
          </Alert>
        ) : (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm leading-none font-medium">
              {t("privacy.retention.label")}
            </legend>
            {RETENTION_OPTIONS.map((option) => {
              const value = toValue(option);
              return (
                <label
                  key={value}
                  className="flex items-center gap-2 text-sm has-disabled:opacity-70"
                >
                  <input
                    type="radio"
                    name={groupName}
                    value={value}
                    checked={choice === option}
                    disabled={!canChange || update.isPending}
                    onChange={() => setSelected(option)}
                    aria-describedby={willDelete ? warningId : undefined}
                    className="accent-primary size-4"
                  />
                  {t(`privacy.retention.options.${value}`)}
                </label>
              );
            })}
          </fieldset>
        )}
        {willDelete && choice !== null ? (
          <Alert variant="destructive" role="status" id={warningId}>
            <Icons.AlertTriangle aria-hidden />
            <AlertTitle>{t("privacy.retention.warningTitle")}</AlertTitle>
            <AlertDescription>
              {t("privacy.retention.warningBody", { days: choice })}
            </AlertDescription>
          </Alert>
        ) : null}
        {update.error ? (
          <Alert variant="destructive">
            <Icons.AlertTriangle aria-hidden />
            <AlertTitle>{t("privacy.retention.failed")}</AlertTitle>
            <AlertDescription>
              {t(`privacy.errors.${privacyErrorKey(update.error)}`)}
            </AlertDescription>
          </Alert>
        ) : null}
      </SettingsCardContent>
      <SettingsCardFooter>
        {isLoading ? (
          <Skeleton className="h-5 w-full" />
        ) : canChange ? (
          <>
            <span>{t("privacy.retention.info")}</span>
            {willDelete && choice !== null ? (
              <ConfirmAction
                trigger={
                  <Button size="sm" variant="destructive" disabled={!canSave}>
                    {t("privacy.retention.save")}
                  </Button>
                }
                title={t("privacy.retention.confirmTitle")}
                description={t("privacy.retention.confirmBody", {
                  days: choice,
                })}
                confirmLabel={t("privacy.retention.confirm")}
                destructive
                pending={update.isPending}
                onConfirm={save}
              />
            ) : (
              <Button size="sm" disabled={!canSave} onClick={save}>
                {update.isPending ? <Spinner /> : null}
                {t("privacy.retention.save")}
              </Button>
            )}
          </>
        ) : (
          t("privacy.retention.ownerOnly")
        )}
      </SettingsCardFooter>
    </SettingsCard>
  );
}

/** Where the two erase rights live: per contact in the inbox, per workspace. */
function ErasureRequests({ organizationSlug }: { organizationSlug: string }) {
  const { t } = useTranslation("organization");
  const paths = pathsConfig.dashboard.organization(organizationSlug);
  const link =
    "text-primary w-fit text-sm font-medium underline-offset-4 hover:underline";

  return (
    <SettingsCard>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("privacy.erase.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("privacy.erase.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent className="flex flex-col gap-4 text-sm">
        <div className="flex flex-col gap-1">
          <h3 className="font-medium">{t("privacy.erase.contactTitle")}</h3>
          <p className="text-muted-foreground">
            {t("privacy.erase.contactBody")}
          </p>
          <TurboLink href={paths.inbox.index} className={link}>
            {t("privacy.erase.contactLink")}
          </TurboLink>
        </div>
        <div className="flex flex-col gap-1">
          <h3 className="font-medium">{t("privacy.erase.workspaceTitle")}</h3>
          <p className="text-muted-foreground">
            {t("privacy.erase.workspaceBody")}
          </p>
          <TurboLink href={paths.settings.index} className={link}>
            {t("privacy.erase.workspaceLink")}
          </TurboLink>
        </div>
      </SettingsCardContent>
    </SettingsCard>
  );
}
