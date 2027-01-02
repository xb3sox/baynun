"use client";

import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordActions,
  RecordCell,
  RecordLink,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { formatDateTime } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";
import { ChannelLabel, NotProvided } from "~/modules/common/records/values";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { formatRelativeTime } from "~/modules/inbox/lib/format";

import {
  canCancelMission,
  missionReasonKey,
  missionTone,
} from "../lib/missions";
import { CancelMissionDialog } from "./cancel-mission-dialog";

import type { Mission } from "../lib/api";

/**
 * Name, status, how many reached the goal and what waits for a person; the
 * channel and the start join where there is room. The last rem is the menu.
 */
const LIST_CLASS = cn(
  "[--mission-columns:minmax(0,1fr)_6rem_6.5rem_6rem_1rem]",
  "@2xl:[--mission-columns:minmax(0,1fr)_6rem_6.5rem_6rem_6rem_1rem]",
  "@4xl:[--mission-columns:minmax(0,1fr)_6rem_6.5rem_6.5rem_6rem_6rem_1rem]",
  // The list draws its own header cells, so they are hidden from here.
  "@max-4xl:[&>div[aria-hidden]>:nth-child(3)]:hidden @max-2xl:[&>div[aria-hidden]>:nth-child(6)]:hidden",
);

/** On a phone the state stands under the name, and the menu beside both. */
const ROW_CLASS = "max-md:gap-y-1 max-md:py-3";

function useHeaders() {
  const { t } = useTranslation("dashboard");
  return [
    t("missions.columns.mission"),
    t("missions.columns.status"),
    t("missions.fields.channel"),
    t("missions.stats.goalReached"),
    t("missions.columns.toApprove"),
    t("missions.columns.started"),
  ];
}

export function MissionsList({
  organizationId,
  rows,
  hrefFor,
}: {
  organizationId: string;
  rows: readonly Mission[];
  hrefFor: (missionId: string) => string;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <div className="@container w-full">
      <RecordList
        aria-label={t("missions.listLabel")}
        columns="var(--mission-columns)"
        isLastAtEnd
        headers={useHeaders()}
        className={LIST_CLASS}
      >
        {rows.map((mission) => (
          <MissionRow
            key={mission.id}
            organizationId={organizationId}
            mission={mission}
            href={hrefFor(mission.id)}
          />
        ))}
      </RecordList>
    </div>
  );
}

function MissionRow({
  organizationId,
  mission,
  href,
}: {
  organizationId: string;
  mission: Mission;
  href: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const row = useRef<HTMLLIElement>(null);
  const [isCancelling, setIsCancelling] = useState(false);
  const { status, stats, startedAt } = mission;
  const reason =
    status === "failed"
      ? missionReasonKey(mission.statusReason, mission.channel)
      : null;
  const waiting = status === "running" ? stats.awaitingApproval : 0;
  const reached = t("missions.reachedOf", {
    reached: stats.goalReached,
    total: stats.contacts,
  });

  return (
    <RecordRow ref={row} className={ROW_CLASS}>
      <div className="flex min-w-0 flex-col">
        <RecordLink dir="auto" render={<Link href={href} />}>
          {mission.name}
        </RecordLink>
        {reason ? (
          <p className="text-muted-foreground truncate text-[0.8125rem]">
            {t(`missions.reasons.${reason}`)}
          </p>
        ) : null}
      </div>
      <div className="text-muted-foreground col-start-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-[0.8125rem] md:hidden">
        <StatusDot
          tone={missionTone[status]}
          className="text-foreground text-[0.8125rem]"
        >
          {t(`missions.status.${status}`)}
        </StatusDot>
        <span>
          {t("missions.reachedLine", {
            reached: stats.goalReached,
            total: stats.contacts,
          })}
        </span>
        {waiting > 0 ? (
          <span className="text-warning">
            {t("missions.awaitingCount", { count: waiting })}
          </span>
        ) : null}
      </div>
      <RecordCell
        label={t("missions.columns.status")}
        className="text-foreground"
      >
        <StatusDot tone={missionTone[status]}>
          {t(`missions.status.${status}`)}
        </StatusDot>
      </RecordCell>
      <RecordCell
        label={t("missions.fields.channel")}
        className="@max-4xl:hidden"
      >
        <ChannelLabel channel={mission.channel} className="flex" />
      </RecordCell>
      <RecordCell
        label={t("missions.stats.goalReached")}
        className="tabular-nums"
      >
        {reached}
      </RecordCell>
      <RecordCell
        label={t("missions.columns.toApprove")}
        className={cn("tabular-nums", waiting > 0 && "text-warning")}
      >
        {waiting > 0 ? waiting : <NotProvided />}
      </RecordCell>
      <RecordCell className="@max-2xl:hidden">
        {startedAt ? (
          <time
            dateTime={startedAt}
            title={formatDateTime(startedAt, i18n.language)}
          >
            <span className="sr-only">{t("missions.columns.started")}: </span>
            <span className="inline-block first-letter:uppercase">
              {formatRelativeTime(startedAt, i18n.language)}
            </span>
          </time>
        ) : (
          <NotProvided />
        )}
      </RecordCell>
      {canCancelMission(status) ? (
        <RecordActions className="max-md:row-span-2">
          <RowMenu name={mission.name}>
            <DropdownMenuItem
              variant="destructive"
              onClick={() => setIsCancelling(true)}
            >
              <Icons.Ban aria-hidden />
              {t("missions.cancel")}
            </DropdownMenuItem>
          </RowMenu>
        </RecordActions>
      ) : null}
      <CancelMissionDialog
        organizationId={organizationId}
        missionId={mission.id}
        open={isCancelling}
        onOpenChange={setIsCancelling}
        onCancelled={() => row.current?.querySelector("a")?.focus()}
      />
    </RecordRow>
  );
}

/** The list while it loads, row for row in its final shape. */
export function MissionsListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="@container w-full">
      <RecordList
        aria-hidden
        columns="var(--mission-columns)"
        isLastAtEnd
        headers={useHeaders()}
        className={LIST_CLASS}
      >
        {Array.from({ length: rows }, (_, index) => (
          <RecordRow key={index} className={ROW_CLASS}>
            <Skeleton
              className={cn("my-0.5 h-4", index % 2 ? "w-40" : "w-52")}
            />
            <RecordCell>
              <Skeleton className="h-4 w-16" />
            </RecordCell>
            <RecordCell className="@max-4xl:hidden">
              <Skeleton className="h-4 w-20" />
            </RecordCell>
            <RecordCell>
              <Skeleton className="h-4 w-14" />
            </RecordCell>
            <RecordCell>
              <Skeleton className="h-4 w-6" />
            </RecordCell>
            <RecordCell className="@max-2xl:hidden">
              <Skeleton className="ms-auto h-4 w-16" />
            </RecordCell>
            <Skeleton className="col-start-1 my-0.5 h-4 w-56 md:hidden" />
          </RecordRow>
        ))}
      </RecordList>
    </div>
  );
}
