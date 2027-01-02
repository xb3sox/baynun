"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import { ErrorRetry } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordActions,
  RecordCell,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { StatusDot } from "@workspace/ui-web/status-dot";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import { formatClock, formatDayLabel } from "~/modules/inbox/lib/format";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { FlowSaveError } from "../flows/flow-save-error";
import { fetchVersions, restoreVersion, versionsKey } from "../flows/flows-api";
import { useAgentWorkspace } from "../hooks/use-agent-workspace";

import type { AgentVersionSummary } from "../flows/flows-api";

/**
 * The agent's newest versions, one row each. What is live, and "Publish
 * changes", stand in the header above.
 */
export function AgentReleasesView({ agentId }: { agentId: string }) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const { detail, liveVersion } = useAgentWorkspace();
  const canEdit = usePermission({ agent: ["update"] }).allowed;
  const [restoring, setRestoring] = useState<AgentVersionSummary>();
  const [isAsking, setIsAsking] = useState(false);
  const history = useQuery({
    queryKey: versionsKey(orgId, agentId),
    queryFn: () => fetchVersions(orgId, agentId),
    enabled: !!orgId && !!agentId,
  });
  const versions = history.data?.versions;
  const canRestore = canEdit && !!versions && versions.length > 1;
  const live = versions?.find((item) => item.versionNumber === liveVersion);
  // What the newest version changes; undefined while there is nothing to say.
  const changed = liveVersion === null ? undefined : detail?.changedFields;
  const askToRestore = (version: AgentVersionSummary) => () => {
    setRestoring(version);
    setIsAsking(true);
  };
  const backHref = pathsConfig.dashboard
    .organization(activeOrganization?.slug ?? "")
    .agents.detail(agentId);

  return (
    <section
      aria-labelledby="agent-versions"
      className="flex w-full max-w-180 min-w-0 flex-col gap-4 md:pt-2"
    >
      {/* No tab is selected here. A phone has the page picker right above, for
          the way back and for the title. */}
      <TurboLink
        href={backHref}
        className="text-muted-foreground hover:text-foreground focus-visible:outline-ring -mb-2 inline-flex items-center gap-1.5 self-start rounded-sm text-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid max-md:hidden"
      >
        <Icons.ArrowLeft aria-hidden className="size-4 rtl:-scale-x-100" />
        {t("agents.review.back")}
      </TurboLink>
      <h2
        id="agent-versions"
        className="font-heading text-base font-semibold max-md:sr-only"
      >
        {t("agents.review.history")}
      </h2>
      {!versions ? (
        history.isError ? (
          <ErrorRetry
            title={t("agents.flows.versions.loadError")}
            description={t("loadError.fix")}
            retryLabel={t("agents.retry")}
            onRetry={() => history.refetch()}
          />
        ) : (
          <VersionsLoading />
        )
      ) : versions.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("agents.flows.versions.empty")}
        </p>
      ) : (
        <RecordList
          aria-labelledby="agent-versions"
          columns={canRestore ? `${COLUMNS} 7.5rem` : COLUMNS}
        >
          {versions.map((version, index) => (
            <VersionRow
              key={version.id}
              version={version}
              isNewest={index === 0}
              isLive={version.versionNumber === liveVersion}
              changed={index === 0 && version !== live ? changed : undefined}
              // What is live has nothing to restore. The way back to it stands
              // on the edits that wait, unless they are the same already.
              onRestore={
                canRestore && index > 0 && version !== live
                  ? askToRestore(version)
                  : undefined
              }
              onRestoreLive={
                canRestore &&
                index === 0 &&
                live &&
                live !== version &&
                changed?.length !== 0
                  ? askToRestore(live)
                  : undefined
              }
              liveVersion={liveVersion}
            />
          ))}
        </RecordList>
      )}
      <RestoreDialog
        orgId={orgId}
        agentId={agentId}
        version={restoring}
        isOpen={isAsking}
        onClose={() => setIsAsking(false)}
      />
    </section>
  );
}

/** Which one and its state, and when it was saved. */
const COLUMNS = "minmax(0,1fr) 11rem";

function VersionRow({
  version,
  isNewest,
  isLive,
  liveVersion,
  changed,
  onRestore,
  onRestoreLive,
}: {
  version: AgentVersionSummary;
  isNewest: boolean;
  isLive: boolean;
  liveVersion: number | null;
  /** The settings that differ from the live version, when that is known. */
  changed: readonly string[] | undefined;
  onRestore: (() => void) | undefined;
  /** On the edits that wait: puts the live settings in their place. */
  onRestoreLive: (() => void) | undefined;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const { versionNumber: number, createdAt } = version;
  const fields = useFieldNames(changed ?? []);
  const isSame = changed?.length === 0;
  const restore = onRestoreLive ?? onRestore;

  return (
    <RecordRow className="max-md:min-h-16">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3">
        <span className="font-medium">
          {t("agents.review.version", { number })}
        </span>
        {isLive ? (
          <StatusDot tone="success">{t("agents.review.live")}</StatusDot>
        ) : isNewest && !isSame ? (
          <StatusDot tone="warning">
            {t("agents.review.notPublished")}
          </StatusDot>
        ) : null}
        {changed ? (
          <p className="text-muted-foreground w-full text-[0.8125rem]">
            {isSame
              ? t("agents.review.sameAs", { number: liveVersion })
              : t("agents.review.changes", { fields })}
          </p>
        ) : null}
      </div>
      <RecordCell phone="below" className="max-md:text-[0.8125rem] md:text-end">
        <time dateTime={createdAt}>
          {t("agents.review.at", {
            day: formatDayLabel(createdAt, i18n.language),
            time: formatClock(createdAt, i18n.language),
          })}
        </time>
      </RecordCell>
      {restore && (
        <RecordActions className="max-md:row-span-2 max-md:me-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="max-md:min-h-11"
            aria-label={
              onRestoreLive
                ? t("agents.review.restoreLiveLabel", { number: liveVersion })
                : t("agents.review.restoreLabel", { number })
            }
            onClick={restore}
          >
            {onRestoreLive
              ? t("agents.review.restoreLive")
              : t("agents.review.restore")}
          </Button>
        </RecordActions>
      )}
    </RecordRow>
  );
}

/** The settings by name, as the publish dialog calls them. */
function useFieldNames(fields: readonly string[]) {
  const { t, i18n } = useTranslation("dashboard");
  const names: Record<string, string> = {
    systemPrompt: t("agents.review.instructions"),
    modelName: t("agents.review.model"),
    modelProvider: t("agents.review.model"),
    maxTokens: t("agents.review.length"),
    temperature: t("agents.review.temperature"),
    refusalPhrase: t("agents.review.fallback"),
    replyStyle: t("agents.review.style"),
    procedures: t("agents.review.procedures"),
    flows: t("agents.tabs.flows"),
  };
  // A model has two settings behind it, and one name.
  return new Intl.ListFormat(i18n.language, { type: "unit" }).format(
    new Set(
      fields.map((field) => names[field] ?? t("agents.review.configure")),
    ),
  );
}

function VersionsLoading() {
  const { t } = useTranslation("common");
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">{t("loading")}</span>
      <VersionsSkeleton />
    </div>
  );
}

/** The list while it loads, row for row in its final shape. */
export function VersionsSkeleton() {
  return (
    <RecordList aria-hidden columns={COLUMNS}>
      {[0, 1, 2].map((row) => (
        <RecordRow key={row} className="max-md:min-h-16">
          <Skeleton className="h-4 w-24" />
          <RecordCell phone="below">
            <Skeleton className="h-3.5 w-32 md:ms-auto" />
          </RecordCell>
        </RecordRow>
      ))}
    </RecordList>
  );
}

function RestoreDialog({
  orgId,
  agentId,
  version,
  isOpen,
  onClose,
}: {
  orgId: string;
  agentId: string;
  /** The version to bring back. It stays while the window closes. */
  version: AgentVersionSummary | undefined;
  isOpen: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const restore = useMutation({
    mutationFn: (versionId: string) =>
      restoreVersion(orgId, agentId, versionId, "all"),
    onSuccess: async () => {
      onClose();
      toast.add({ title: t("agents.review.restored"), type: "success" });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["agent", orgId, agentId] }),
        queryClient.invalidateQueries({
          queryKey: ["agent-behaviour", orgId, agentId],
        }),
      ]);
    },
  });

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !restore.isPending) onClose();
      }}
      // The next version starts without the last one's error.
      onOpenChangeComplete={(open) => {
        if (!open) restore.reset();
      }}
    >
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            {t("agents.review.restoreTitle", {
              number: version?.versionNumber,
            })}
          </DialogTitle>
          <DialogDescription>
            {t("agents.review.restoreDescription")}
          </DialogDescription>
        </DialogHeader>
        {restore.error ? <FlowSaveError error={restore.error} /> : null}
        <DialogFooter>
          <Button
            variant="outline"
            disabled={restore.isPending}
            onClick={onClose}
          >
            {t("agents.review.cancel")}
          </Button>
          <Button
            disabled={restore.isPending}
            onClick={() => version && restore.mutate(version.id)}
          >
            {restore.isPending && <Spinner aria-hidden />}
            {t("agents.review.restore")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
