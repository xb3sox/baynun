"use client";

import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { ErrorRetry } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { errorKeyOf, RecordsApiError } from "~/modules/common/records/errors";
import { RowMenu } from "~/modules/common/records/row-menu";
import { StatusBadge } from "~/modules/common/records/status-badge";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { missions } from "../lib/api";
import {
  canCancelMission,
  missionReasonKey,
  missionTone,
} from "../lib/missions";
import { BackToMissions } from "./back-to-missions";
import { CancelMissionDialog } from "./cancel-mission-dialog";
import { ApprovalQueue } from "./mission-approvals";
import { MissionContacts } from "./mission-contacts";
import {
  MISSION_GRID,
  MISSION_MAIN,
  MISSION_RESULTS,
  MISSION_SETUP,
  MISSION_SETUP_ALONE,
} from "./mission-layout";
import { MissionResults, MissionSetupPanel } from "./mission-panels";
import { MissionSkeleton } from "./mission-skeleton";

import type { Mission } from "../lib/api";

export function MissionView({ missionId }: { missionId: string }) {
  const { activeOrganization } = useActiveOrganization();
  if (!activeOrganization) return <MissionSkeleton />;
  return (
    <MissionPage
      key={missionId}
      organizationId={activeOrganization.id}
      organizationSlug={activeOrganization.slug}
      missionId={missionId}
    />
  );
}

export function MissionPage({
  organizationId,
  organizationSlug,
  missionId,
}: {
  organizationId: string;
  organizationSlug: string;
  missionId: string;
}) {
  const { t } = useTranslation("dashboard");
  const paths = pathsConfig.dashboard.organization(organizationSlug);
  const query = useQuery(missions.queries.detail(organizationId, missionId));

  if (query.error instanceof RecordsApiError && query.error.status === 404) {
    return (
      <EmptyState
        icon={<Icons.Send />}
        title={t("missions.notFound")}
        description={t("missions.notFoundDescription")}
        className="w-full"
      >
        <Button
          variant="outline"
          nativeButton={false}
          render={<Link href={paths.missions} />}
        >
          {t("missions.back")}
        </Button>
      </EmptyState>
    );
  }
  if (query.isPending) return <MissionSkeleton />;
  // A refresh that failed leaves the page, and what is being typed, in place.
  if (!query.data) {
    return (
      <div className="flex w-full min-w-0 flex-col gap-6">
        <BackToMissions href={paths.missions} />
        <ErrorRetry
          title={t("missions.loadOneError")}
          description={
            errorKeyOf(query.error) === "errorForbidden"
              ? t("records.errorForbidden")
              : t("loadError.fix")
          }
          retryLabel={t("records.retry")}
          onRetry={() => query.refetch()}
        />
      </div>
    );
  }

  const mission = query.data;
  const target = { organizationId, missionId };
  const hasContacts = mission.stats.contacts > 0;
  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <div className="flex flex-col gap-2">
        <BackToMissions href={paths.missions} />
        <MissionHeader
          organizationId={organizationId}
          mission={mission}
          channelsHref={paths.channels}
        />
      </div>
      <div className={MISSION_GRID}>
        {hasContacts ? (
          <MissionResults mission={mission} className={MISSION_RESULTS} />
        ) : null}
        <div className={MISSION_MAIN}>
          {mission.status === "running" ? (
            <ApprovalQueue
              {...target}
              waiting={mission.stats.awaitingApproval}
              contactHref={paths.contacts.contact}
              conversationHref={paths.inbox.conversation}
            />
          ) : null}
          <MissionContacts
            {...target}
            total={mission.stats.contacts}
            isRunning={mission.status === "running"}
            contactHref={paths.contacts.contact}
            conversationHref={paths.inbox.conversation}
          />
        </div>
        <MissionSetupPanel
          organizationId={organizationId}
          mission={mission}
          segmentHref={(id) => `${paths.contacts.index}?segment=${id}`}
          className={hasContacts ? MISSION_SETUP : MISSION_SETUP_ALONE}
        />
      </div>
    </div>
  );
}

function MissionHeader({
  organizationId,
  mission,
  channelsHref,
}: {
  organizationId: string;
  mission: Mission;
  channelsHref: string;
}) {
  const { t } = useTranslation("dashboard");
  const title = useRef<HTMLSpanElement>(null);
  const [isCancelling, setIsCancelling] = useState(false);
  const { status } = mission;
  const reason =
    status === "failed"
      ? missionReasonKey(mission.statusReason, mission.channel)
      : null;
  return (
    <PageHeader
      // The menu stands beside the title at every width, a long goal too.
      className="relative max-sm:[&_h1]:pe-12 sm:[&>div]:flex-nowrap sm:[&>div>:last-child]:shrink-0"
      title={
        <span
          ref={title}
          tabIndex={-1}
          dir="auto"
          className="block scroll-mt-24 outline-none"
        >
          {mission.name}
        </span>
      }
      description={
        <span dir="auto" className="block wrap-anywhere">
          {mission.goal}
        </span>
      }
      status={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <StatusBadge tone={missionTone[status]}>
            {t(`missions.status.${status}`)}
          </StatusBadge>
          {reason ? <span>{t(`missions.reasons.${reason}`)}</span> : null}
          {/* The cause is there; the other ones have nothing to open. */}
          {reason && reason !== "segmentDeleted" && reason !== "other" ? (
            <Link
              href={channelsHref}
              className="text-primary rounded-sm underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid"
            >
              {t("missions.links.channels")}
            </Link>
          ) : null}
        </span>
      }
      actions={
        canCancelMission(status) || isCancelling ? (
          <div className="max-sm:absolute max-sm:-end-3.5 max-sm:-top-2">
            <RowMenu name={mission.name}>
              <DropdownMenuItem
                variant="destructive"
                onClick={() => setIsCancelling(true)}
              >
                <Icons.Ban aria-hidden />
                {t("missions.cancel")}
              </DropdownMenuItem>
            </RowMenu>
            <CancelMissionDialog
              organizationId={organizationId}
              missionId={mission.id}
              open={isCancelling}
              onOpenChange={setIsCancelling}
              onCancelled={() => title.current?.focus()}
            />
          </div>
        ) : undefined
      }
    />
  );
}
