"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { Card } from "@workspace/ui-web/card";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmAction } from "~/modules/channels/components/confirm-action";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { formatDateTime } from "~/modules/common/records/format";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { missions } from "../lib/api";
import {
  canCancelMission,
  MISSION_STATS,
  missionReasonKey,
} from "../lib/missions";
import { useMissionErrorText } from "../lib/use-mission-error";
import { MissionDetail } from "./mission-detail";
import { MissionForm } from "./mission-form";

import type { Mission } from "../lib/api";
import type { MissionStatus } from "../lib/missions";

const STATUS_VARIANT = {
  running: "default",
  completed: "success",
  cancelled: "outline",
  failed: "destructive",
} as const satisfies Record<MissionStatus, string>;

/**
 * Missions (issue #647, API #533): the owner defines a goal, an audience and
 * a WhatsApp template (or, #648, a Telegram bot or a Page and a first
 * message); the worker follows up with each contact until the goal is
 * reached, they decline or opt out, or the limit is hit. This page
 * lists the missions with their outcomes, starts new ones, and opens one to
 * approve drafts and see each contact's result.
 */
export function MissionsView() {
  const { activeOrganization } = useActiveOrganization();
  if (!activeOrganization) return <ViewSkeleton />;
  return (
    <Missions
      organizationId={activeOrganization.id}
      organizationSlug={activeOrganization.slug}
    />
  );
}

function ViewSkeleton() {
  return (
    <div className="flex w-full flex-col gap-4" aria-hidden="true">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

export function Missions({
  organizationId,
  organizationSlug,
}: {
  organizationId: string;
  organizationSlug: string;
}) {
  const { t } = useTranslation("dashboard");
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const query = useQuery(missions.queries.list(organizationId));
  const list = query.data?.missions ?? [];

  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <PageHeader
        title={t("missions.title")}
        description={t("missions.description")}
        actions={
          creating ? null : (
            <Button type="button" size="sm" onClick={() => setCreating(true)}>
              <Icons.Plus aria-hidden="true" />
              {t("missions.new")}
            </Button>
          )
        }
      />

      {creating ? (
        <MissionForm
          organizationId={organizationId}
          onDone={() => setCreating(false)}
        />
      ) : null}

      {creating ? null : query.isPending ? (
        <Skeleton className="h-32 w-full" aria-hidden="true" />
      ) : query.isError ? (
        <LoadErrorRow
          title={t("missions.loadError")}
          retryLabel={t("records.retry")}
          onRetry={() => void query.refetch()}
        />
      ) : list.length === 0 ? (
        <EmptyState
          icon={<Icons.Send />}
          title={t("missions.emptyTitle")}
          description={t("missions.empty")}
        />
      ) : (
        <ul
          aria-label={t("missions.listLabel")}
          className="flex flex-col gap-3"
        >
          {list.map((mission) => (
            <MissionRow
              key={mission.id}
              organizationId={organizationId}
              organizationSlug={organizationSlug}
              mission={mission}
              isOpen={openId === mission.id}
              onToggle={() =>
                setOpenId((current) =>
                  current === mission.id ? null : mission.id,
                )
              }
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function MissionRow({
  organizationId,
  organizationSlug,
  mission,
  isOpen,
  onToggle,
}: {
  organizationId: string;
  organizationSlug: string;
  mission: Mission;
  isOpen: boolean;
  onToggle: () => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useMissionErrorText();
  const count = new Intl.NumberFormat(i18n.language, {
    numberingSystem: "latn",
  });
  const cancel = useMutation({
    ...missions.mutations.cancel,
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: missions.queries.all(organizationId),
      });
    },
  });
  const status = mission.status;
  const reason =
    status === "failed" ? missionReasonKey(mission.statusReason) : null;
  const detailId = `mission-${mission.id}-detail`;
  const waiting = status === "running" ? mission.stats.awaitingApproval : 0;

  return (
    <li>
      <Card className="flex flex-col gap-3 p-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 dir="auto" className="min-w-0 truncate font-medium">
                {mission.name}
              </h2>
              <Badge variant={STATUS_VARIANT[status]}>
                {t(`missions.status.${status}`)}
              </Badge>
              {waiting > 0 ? (
                <Badge variant="secondary">
                  {t("missions.awaitingCount", { count: waiting })}
                </Badge>
              ) : null}
            </div>
            <p dir="auto" className="text-muted-foreground text-sm">
              {mission.goal}
            </p>
            <p className="text-muted-foreground text-xs">
              {t(`missions.fields.channelOptions.${mission.channel}`)}
              {mission.templateName && (
                <>
                  {" "}
                  · <bdi dir="ltr">{mission.templateName}</bdi>
                </>
              )}
              {" · "}
              {mission.segmentName ? (
                <bdi dir="auto">{mission.segmentName}</bdi>
              ) : (
                t("missions.segmentDeleted")
              )}
              {" · "}
              {t(`missions.approval.${mission.approval}`)}
              {mission.startedAt
                ? ` · ${t("missions.startedAt", {
                    time: formatDateTime(mission.startedAt, i18n.language),
                  })}`
                : null}
            </p>
            {reason ? (
              <p className="text-destructive text-sm">
                {t(`missions.reasons.${reason}`)}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-expanded={isOpen}
              aria-controls={isOpen ? detailId : undefined}
              onClick={onToggle}
            >
              {isOpen ? t("missions.close") : t("missions.open")}
            </Button>
            {canCancelMission(status) ? (
              <ConfirmAction
                trigger={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={cancel.isPending}
                  >
                    {t("missions.cancel")}
                  </Button>
                }
                title={t("missions.cancelTitle")}
                description={t("missions.cancelBody")}
                confirmLabel={t("missions.cancel")}
                destructive
                pending={cancel.isPending}
                onConfirm={() =>
                  cancel.mutate(
                    { organizationId, missionId: mission.id },
                    {
                      onSuccess: () =>
                        toast.add({
                          title: t("missions.cancelled"),
                          type: "success",
                        }),
                      onError: (error) =>
                        toast.add({ title: errorText(error), type: "error" }),
                    },
                  )
                }
              />
            ) : null}
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4 lg:grid-cols-7">
          {MISSION_STATS.map((stat) => (
            <div key={stat} className="flex flex-col">
              <dt className="text-muted-foreground text-xs">
                {t(`missions.stats.${stat}`)}
              </dt>
              <dd className="font-medium tabular-nums">
                {count.format(mission.stats[stat])}
              </dd>
            </div>
          ))}
        </dl>
        {isOpen ? (
          <div id={detailId}>
            <MissionDetail
              organizationId={organizationId}
              organizationSlug={organizationSlug}
              mission={mission}
            />
          </div>
        ) : null}
      </Card>
    </li>
  );
}
