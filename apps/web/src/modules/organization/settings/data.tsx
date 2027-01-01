"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import { Disclosure } from "@workspace/ui-web/disclosure";
import { Icons } from "@workspace/ui-web/icons";
import { OptionRows } from "@workspace/ui-web/option-rows";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { LeaveGuard } from "~/modules/common/forms/leave-guard";
import {
  DangerZone,
  DangerZoneItem,
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardFooter,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { saveBlob } from "~/modules/common/save-blob";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { Bone } from "~/modules/common/states/skeletons";
import { TurboLink } from "~/modules/common/turbo-link";
import { neverLoaded } from "~/modules/inbox/lib/api";

import { useActiveOrganization } from "../hooks/use-active-organization";
import {
  privacy,
  privacyAccess,
  privacyErrorKey,
  RETENTION_OPTIONS,
  shortensRetention,
} from "../lib/privacy";
import { useTwoFactorBlock } from "./use-two-factor-block";

import type { RetentionChoice } from "../lib/privacy";

/**
 * Settings → Data & privacy (issue #76): the owner downloads the workspace
 * export and sets the conversation retention window; everyone sees where
 * contact and workspace erase live. Who may not change a section reads its
 * value and who can, matching the privacy API's checks.
 */
export function DataPrivacySettings({
  organizationId,
  organizationSlug,
  role: serverRole,
  activityHref,
}: {
  organizationId: string;
  organizationSlug: string;
  /** The member's role as the server read it, for the first paint. */
  role?: string;
  /** The activity log, for who may read it. */
  activityHref?: string;
}) {
  const { activeMember, isMemberLoading } = useActiveOrganization();
  const access = privacyAccess(
    isMemberLoading ? serverRole : activeMember?.role,
  );
  const isLoading = isMemberLoading && !serverRole;
  // The API then refuses both; the page's notice says what to do first.
  const isBlocked = useTwoFactorBlock(organizationId);

  return (
    <>
      {isBlocked ? null : (
        <>
          <ExportData
            organizationId={organizationId}
            isLoading={isLoading}
            canExport={access.canExport}
          />
          <RetentionSetting
            organizationId={organizationId}
            isLoading={isLoading}
            canChange={access.canChangeRetention}
          />
          {activityHref ? <ActivityLink href={activityHref} /> : null}
        </>
      )}
      <ErasureRequests organizationSlug={organizationSlug} />
    </>
  );
}

/** A section with one button: level with its title, below it on a phone. */
function SectionHeader({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <SettingsCardHeader>
        <SettingsCardTitle>{title}</SettingsCardTitle>
        <SettingsCardDescription>{description}</SettingsCardDescription>
      </SettingsCardHeader>
      {action ? (
        <div className="shrink-0 *:w-full sm:min-w-38">{action}</div>
      ) : null}
    </div>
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
    // The alert below says why; a toast would say it twice.
    onError: () => undefined,
  });

  return (
    <SettingsCard disabled={!isLoading && !canExport}>
      <SectionHeader
        title={t("privacy.export.title")}
        description={t("privacy.export.description")}
        action={
          isLoading ? (
            <Bone className="h-9 rounded-md max-md:h-11" />
          ) : canExport ? (
            <ConfirmDialog
              trigger={
                <Button variant="outline" disabled={exportData.isPending}>
                  {exportData.isPending ? <Spinner /> : null}
                  {exportData.isPending
                    ? t("privacy.export.preparing")
                    : t("privacy.export.cta")}
                </Button>
              }
              title={t("privacy.export.confirmTitle")}
              description={t("privacy.export.confirmBody")}
              confirmLabel={t("privacy.export.confirm")}
              pending={exportData.isPending}
              onConfirm={() => exportData.mutate({ organizationId })}
            />
          ) : null
        }
      />
      {exportData.error ? (
        <Alert variant="destructive">
          <Icons.AlertTriangle aria-hidden />
          <AlertTitle>{t("privacy.export.failed")}</AlertTitle>
          <AlertDescription>
            {t(`privacy.errors.${privacyErrorKey(exportData.error)}`)}
          </AlertDescription>
        </Alert>
      ) : null}
      <SettingsCardFooter>
        {isLoading ? (
          <Bone className="my-1 h-3 w-2/3 rounded-full" />
        ) : (
          <p>
            {canExport
              ? t("privacy.export.info")
              : t("privacy.export.ownerOnly")}
          </p>
        )}
      </SettingsCardFooter>
      <Disclosure
        label={t("privacy.export.scope")}
        className="-my-2"
        contentClassName="flex max-w-prose flex-col gap-2 pt-0 text-sm text-pretty"
      >
        <p>{t("privacy.export.includes")}</p>
        <p className="text-muted-foreground">{t("privacy.export.excludes")}</p>
      </Disclosure>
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
  const { t } = useTranslation(["organization", "common", "dashboard"]);
  const queryClient = useQueryClient();
  const choices = useRef<HTMLDivElement>(null);
  const query = privacy.queries.retention(organizationId);
  const retention = useQuery(query);
  // Undefined until the owner picks something other than the saved window.
  const [selected, setSelected] = useState<RetentionChoice | undefined>();

  // Cancel and Save leave the page once used, so focus returns to the choice.
  const focusChoice = () =>
    requestAnimationFrame(() =>
      choices.current
        ?.querySelector<HTMLElement>("[role=radio][aria-checked=true]")
        ?.focus(),
    );

  const update = useMutation({
    ...privacy.mutations.updateRetention,
    onSuccess: ({ retentionDays }) => {
      queryClient.setQueryData(query.queryKey, { retentionDays });
      setSelected(undefined);
      focusChoice();
      toast.add({ title: t("privacy.retention.saved"), type: "success" });
    },
    // The alert below says why; a toast would say it twice.
    onError: () => undefined,
  });

  const current = retention.data?.retentionDays ?? null;
  const choice = selected === undefined ? current : selected;
  const isDirty = !!retention.data && choice !== current;
  const willDelete = isDirty && shortensRetention(current, choice);
  const save = () => update.mutate({ organizationId, retentionDays: choice });

  return (
    <SettingsCard disabled={!isLoading && !canChange}>
      {/* Picked is not saved: nobody should leave believing it is. */}
      <LeaveGuard isDirty={isDirty} />
      <SettingsCardHeader>
        <SettingsCardTitle>{t("privacy.retention.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("privacy.retention.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent className="flex flex-col gap-4">
        {neverLoaded(retention) ? (
          <LoadErrorRow
            title={t("privacy.retention.loadError")}
            retryLabel={t("dashboard:records.retry")}
            onRetry={() => retention.refetch()}
          />
        ) : !retention.data || isLoading ? (
          <RetentionSkeleton />
        ) : canChange ? (
          <div ref={choices}>
            <OptionRows
              label={t("privacy.retention.label")}
              options={RETENTION_OPTIONS.map((option) => ({
                value: toValue(option),
                label: t(`privacy.retention.options.${toValue(option)}`),
              }))}
              value={toValue(choice)}
              onChange={(next) =>
                setSelected(
                  RETENTION_OPTIONS.find((option) => toValue(option) === next),
                )
              }
              disabled={update.isPending}
            />
          </div>
        ) : (
          <p className="text-sm font-medium">
            {t(`privacy.retention.options.${toValue(current)}`)}
          </p>
        )}
        {/* Always in the page, so a screen reader hears what a choice does. */}
        <div role="status" className={willDelete ? undefined : "sr-only"}>
          {willDelete && choice !== null ? (
            <Alert variant="destructive" role="none">
              <Icons.AlertTriangle aria-hidden />
              <AlertTitle>{t("privacy.retention.warningTitle")}</AlertTitle>
              <AlertDescription>
                {t("privacy.retention.warningBody", { days: choice })}
              </AlertDescription>
            </Alert>
          ) : isDirty ? (
            t("common:ui.unsaved")
          ) : null}
        </div>
        {update.error ? (
          <Alert variant="destructive">
            <Icons.AlertTriangle aria-hidden />
            <AlertTitle>{t("privacy.retention.failed")}</AlertTitle>
            <AlertDescription>
              {t(`privacy.errors.${privacyErrorKey(update.error)}`)}
            </AlertDescription>
          </Alert>
        ) : null}
        {isDirty ? (
          <div className="flex justify-end gap-2 max-sm:*:flex-1">
            <Button
              variant="outline"
              disabled={update.isPending}
              onClick={() => {
                setSelected(undefined);
                update.reset();
                focusChoice();
              }}
            >
              {t("common:cancel")}
            </Button>
            {willDelete && choice !== null ? (
              // This window deletes: nothing is saved before the owner says so.
              <ConfirmDialog
                trigger={
                  <Button disabled={update.isPending}>
                    {update.isPending ? <Spinner /> : null}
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
              <Button disabled={update.isPending} onClick={save}>
                {update.isPending ? <Spinner /> : null}
                {t("privacy.retention.save")}
              </Button>
            )}
          </div>
        ) : null}
      </SettingsCardContent>
      <SettingsCardFooter>
        {isLoading ? (
          <Bone className="my-1 h-3 w-1/2 rounded-full" />
        ) : (
          <p>
            {canChange
              ? t("privacy.retention.info")
              : t("privacy.retention.ownerOnly")}
          </p>
        )}
      </SettingsCardFooter>
    </SettingsCard>
  );
}

/** As tall as the choices it stands for. */
function RetentionSkeleton() {
  return (
    <div aria-hidden className="bg-card divide-y rounded-lg border">
      {RETENTION_OPTIONS.map((option) => (
        <div
          key={toValue(option)}
          className="flex h-11 items-center gap-3 px-3.5"
        >
          <Bone className="size-4 rounded-full" />
          <Bone className="h-3 w-1/2 rounded-full" />
        </div>
      ))}
    </div>
  );
}

function ActivityLink({ href }: { href: string }) {
  const { t } = useTranslation("organization");
  return (
    <SettingsCard>
      <SectionHeader
        title={t("activity.title")}
        description={t("activity.description")}
        action={
          <TurboLink
            href={href}
            className={buttonVariants({ variant: "outline" })}
          >
            {t("activity.open")}
          </TurboLink>
        }
      />
    </SettingsCard>
  );
}

/** Both as wide as the longer one. */
const eraseLink = cn(buttonVariants({ variant: "outline" }), "sm:min-w-54");

/** Where the two erase rights live: per contact in the inbox, per workspace. */
function ErasureRequests({ organizationSlug }: { organizationSlug: string }) {
  const { t } = useTranslation("organization");
  const paths = pathsConfig.dashboard.organization(organizationSlug);

  return (
    <DangerZone
      title={t("privacy.erase.title")}
      description={t("privacy.erase.description")}
    >
      <DangerZoneItem
        title={t("privacy.erase.contactTitle")}
        description={t("privacy.erase.contactBody")}
        action={
          <TurboLink href={paths.inbox.index} className={eraseLink}>
            {t("privacy.erase.contactLink")}
          </TurboLink>
        }
      />
      <DangerZoneItem
        title={t("privacy.erase.workspaceTitle")}
        description={t("privacy.erase.workspaceBody")}
        action={
          <TurboLink href={paths.settings.index} className={eraseLink}>
            {t("privacy.erase.workspaceLink")}
          </TurboLink>
        }
      />
    </DangerZone>
  );
}
