"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { FlowSaveError } from "../flows/flow-save-error";
import { fetchVersions, restoreVersion, versionsKey } from "../flows/flows-api";
import { agents } from "../lib/api";
import { AgentStatus } from "./agent-status";

import type { AgentVersionSummary } from "../flows/flows-api";

/** What is live now; "Publish release" in the header ships a new one. */
export function AgentReleasesView({ agentId }: { agentId: string }) {
  const { t, i18n } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const query = useQuery(agents.queries.detail(orgId, agentId));
  const agent = query.data?.agent;

  const routes = pathsConfig.dashboard.organization(
    activeOrganization?.slug ?? "",
  ).agents;
  const canPublish = usePermission({ agent: ["publish"] }).allowed;
  const history = useQuery({
    queryKey: versionsKey(orgId, agentId),
    queryFn: () => fetchVersions(orgId, agentId),
    enabled: !!orgId && !!agentId,
  });
  const canEdit = usePermission({ agent: ["update"] }).allowed;
  const queryClient = useQueryClient();
  const [restoring, setRestoring] = useState<AgentVersionSummary | null>(null);
  const restore = useMutation({
    mutationFn: (versionId: string) =>
      restoreVersion(orgId, agentId, versionId, "all"),
    onSuccess: async () => {
      setRestoring(null);
      toast.add({ title: t("agents.review.restored"), type: "success" });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["agent", orgId, agentId] }),
        queryClient.invalidateQueries({
          queryKey: ["agent-behaviour", orgId, agentId],
        }),
      ]);
    },
  });
  const date = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: "medium",
    timeStyle: "short",
    numberingSystem: "latn",
    calendar: "gregory",
  });
  if (query.isError || history.isError)
    return (
      <div role="alert" className="grid justify-items-start gap-2">
        {t("agents.flows.versions.loadError")}
        <Button
          variant="outline"
          onClick={() => {
            void query.refetch();
            void history.refetch();
          }}
        >
          {t("agents.retry")}
        </Button>
      </div>
    );
  if (!agent || !history.data) return <Skeleton className="h-32 w-full" />;

  return (
    <Card>
      <CardHeader className="gap-1 p-4 sm:p-5">
        <CardTitle className="flex flex-wrap items-center gap-2">
          {t("agents.releasesTab.title")}
          <AgentStatus status={agent.status} />
        </CardTitle>
        <CardDescription>
          {agent.currentReleaseId
            ? t("agents.releasesTab.live")
            : t("agents.releasesTab.none")}
        </CardDescription>
        {!canPublish && (
          <CardDescription>{t("agents.review.owner")}</CardDescription>
        )}
        {agent.currentReleaseId && (
          <Link
            href={routes.deploy(agentId)}
            className="text-primary mt-2 w-fit text-sm underline underline-offset-4"
          >
            {t("agents.review.verify")}
          </Link>
        )}
      </CardHeader>
      <section className="border-t p-4 sm:p-5">
        <h2 className="font-semibold">{t("agents.review.history")}</h2>
        {history.data.versions.length === 0 && (
          <p className="text-muted-foreground py-3 text-sm">
            {t("agents.flows.versions.empty")}
          </p>
        )}
        <ol className="divide-y">
          {history.data.versions.map((version, index) => (
            <li
              key={version.id}
              className="flex flex-wrap items-center gap-2 py-3 text-sm"
            >
              <span className="font-medium">
                {t("agents.review.version", { number: version.versionNumber })}
              </span>
              {agent.currentReleaseId && version.isLive ? (
                <span className="text-success">{t("agents.review.live")}</span>
              ) : version.id === query.data?.latestVersion?.id ? (
                <span className="text-muted-foreground">
                  {t("agents.review.draft")}
                </span>
              ) : null}
              <span className="ms-auto flex items-center gap-2">
                <time
                  dateTime={version.createdAt}
                  className="text-muted-foreground"
                >
                  {date.format(new Date(version.createdAt))}
                </time>
                {canEdit && index > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={t("agents.review.restoreLabel", {
                      number: version.versionNumber,
                    })}
                    onClick={() => {
                      restore.reset();
                      setRestoring(version);
                    }}
                  >
                    {t("agents.review.restore")}
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ol>
        {history.data.versions.length > 1 && (
          <p className="text-muted-foreground mt-3 text-sm">
            {t("agents.review.scope")}
          </p>
        )}
      </section>
      <Dialog
        open={restoring !== null}
        onOpenChange={(isOpen) => !isOpen && setRestoring(null)}
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>
              {t("agents.review.restoreTitle", {
                number: restoring?.versionNumber,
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
              onClick={() => setRestoring(null)}
            >
              {t("agents.review.cancel")}
            </Button>
            <Button
              disabled={restore.isPending}
              onClick={() => restoring && restore.mutate(restoring.id)}
            >
              {restore.isPending && <Spinner aria-hidden />}
              {t("agents.review.restore")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
