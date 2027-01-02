"use client";

import { useState } from "react";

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

import { pathsConfig } from "~/config/paths";
import { PersonAvatar } from "~/modules/common/records/person-avatar";
import { RowMenu } from "~/modules/common/records/row-menu";
import { NotProvided } from "~/modules/common/records/values";
import { TurboLink } from "~/modules/common/turbo-link";
import { ChannelIcon } from "~/modules/inbox/components/conversation-meta";
import { formatDateTime, formatRelativeTime } from "~/modules/inbox/lib/format";
import { usePermission } from "~/modules/organization/hooks/use-permission";
import { formatCount } from "~/modules/overview/lib/format";

import { PauseAgentDialog, TurnOnAgentButton } from "./agent-pause";
import { AgentStatusDot } from "./agent-status";

import type { AgentList, AgentStatsRow } from "../lib/api";
import type { ComponentProps } from "react";

/**
 * Name, status and last activity; from `lg` also the numbers; from `xl` the
 * channels too. What is left over goes to the name.
 */
const LIST_CLASS = cn(
  "[--agent-columns:minmax(0,1fr)_6.5rem_7rem_1rem]",
  "lg:[--agent-columns:minmax(0,1fr)_6.5rem_6rem_5.5rem_7rem_1rem]",
  "xl:[--agent-columns:minmax(0,1fr)_6.5rem_11.5rem_6rem_5.5rem_7rem_1rem]",
  // The list draws its own header cells, so they are hidden from here.
  "max-xl:[&>div[aria-hidden]>:nth-child(3)]:hidden max-lg:[&>div[aria-hidden]>:nth-child(4)]:hidden max-lg:[&>div[aria-hidden]>:nth-child(5)]:hidden",
);

/** Two lines at every width: what the agent does stands under its name. */
const ROW_CLASS = "min-h-16 md:min-h-15";

/** A number stands under the end of its column's name. */
const NUMBER_CLASS = "max-lg:hidden text-end tabular-nums";

const NAME_CLASS = "flex min-w-0 flex-1 flex-col";

function useHeaders() {
  const { t } = useTranslation("dashboard");
  return [
    t("records.agent"),
    t("agents.columns.status"),
    t("channels.agentTab.nav"),
    <span key="conversations" className="block truncate text-end">
      {t("agents.stats.conversations")}
    </span>,
    <span key="answered" className="block truncate text-end">
      {t("agents.stats.answerRate")}
    </span>,
    t("agents.stats.lastActivity"),
  ];
}

export type AgentRowData = AgentList["agents"][number];

/** What is known about a row's activity. */
export type AgentActivity =
  | { readonly state: "loading" }
  | { readonly state: "failed" }
  | { readonly state: "ready"; readonly stats: AgentStatsRow | undefined };

/** Where customers reach it, or null while (or where) nobody can say. */
export type AgentChannels =
  | readonly {
      readonly channel: ComponentProps<typeof ChannelIcon>["channel"];
      readonly name: string;
    }[]
  | null;

export function AgentsList({
  rows,
  organizationSlug,
  activityOf,
  channelsOf,
}: {
  rows: readonly AgentRowData[];
  organizationSlug: string;
  activityOf: (agent: AgentRowData) => AgentActivity;
  channelsOf: (agent: AgentRowData) => AgentChannels;
}) {
  const { t } = useTranslation("dashboard");
  const canPause = usePermission({ agent: ["update"] }).allowed;
  return (
    <RecordList
      aria-label={t("agents.listTitle")}
      columns="var(--agent-columns)"
      isLastAtEnd
      headers={useHeaders()}
      className={LIST_CLASS}
    >
      {rows.map((agent) => (
        <AgentRow
          key={agent.id}
          agent={agent}
          organizationSlug={organizationSlug}
          activity={activityOf(agent)}
          channels={channelsOf(agent)}
          canPause={canPause}
        />
      ))}
    </RecordList>
  );
}

function AgentRow({
  agent,
  organizationSlug,
  activity,
  channels,
  canPause,
}: {
  agent: AgentRowData;
  organizationSlug: string;
  activity: AgentActivity;
  channels: AgentChannels;
  canPause: boolean;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const [isPausing, setIsPausing] = useState(false);
  const routes = pathsConfig.dashboard.organization(organizationSlug).agents;
  const name = agent.name || t("agents.defaultName");
  const canTurnOn = canPause && agent.status === "paused";
  const channelNames = channels?.length
    ? new Intl.ListFormat(i18n.language, { type: "unit" }).format(
        channels.map((item) => item.name),
      )
    : null;

  return (
    <RecordRow className={ROW_CLASS}>
      <div className="flex min-w-0 items-center gap-3">
        <PersonAvatar name={name} />
        <div className={NAME_CLASS}>
          {/* The button takes a line of its own before it takes the name's. */}
          <div
            className={cn(
              "flex min-w-0 items-center gap-x-2 gap-y-1",
              canTurnOn && "flex-wrap",
            )}
          >
            <RecordLink
              title={name}
              render={<TurboLink href={routes.detail(agent.id)} />}
            >
              {/* Its own width and direction, so a long name loses its end. */}
              <bdi dir="auto" className="block truncate">
                {name}
              </bdi>
            </RecordLink>
            {/* Where the Channels column has no room. */}
            {channels?.length ? (
              <span className="flex shrink-0 gap-1 xl:hidden [&_svg]:size-3.5">
                {channels.map(({ channel }) => (
                  <ChannelIcon key={channel} channel={channel} />
                ))}
              </span>
            ) : null}
            {canTurnOn && (
              // Above the row's link, which covers all of it.
              <TurnOnAgentButton
                agent={{ id: agent.id, name }}
                className="relative z-1 shrink-0 max-md:min-h-11"
              />
            )}
          </div>
          {agent.description ? (
            <bdi
              dir="auto"
              title={agent.description}
              className="text-muted-foreground max-w-full self-start truncate text-[0.8125rem] max-md:hidden"
            >
              {agent.description}
            </bdi>
          ) : null}
          <PhoneActivity activity={activity} />
        </div>
      </div>
      <RecordCell label={t("agents.columns.status")} className="flex">
        <AgentStatusDot status={agent.status} className="text-foreground" />
      </RecordCell>
      <RecordCell
        label={t("channels.agentTab.nav")}
        className="max-xl:hidden"
        title={channelNames ?? undefined}
      >
        {channelNames ?? (channels ? t("agents.channelsNone") : <EmptyValue />)}
      </RecordCell>
      <ActivityCells activity={activity} status={agent.status} />
      {/* On a phone the row opens the agent, and its tabs lead to the rest. */}
      <RecordActions className="max-md:hidden">
        <RowMenu name={name}>
          <DropdownMenuItem
            render={<TurboLink href={routes.detail(agent.id)} />}
          >
            <Icons.MessageCircle aria-hidden />
            {t("agents.tabs.test")}
          </DropdownMenuItem>
          <DropdownMenuItem
            render={<TurboLink href={routes.knowledge(agent.id)} />}
          >
            <Icons.BookOpen aria-hidden />
            {t("agents.knowledge")}
          </DropdownMenuItem>
          <DropdownMenuItem
            render={<TurboLink href={routes.behaviour(agent.id)} />}
          >
            <Icons.Settings2 aria-hidden />
            {t("agents.review.configure")}
          </DropdownMenuItem>
          <DropdownMenuItem
            render={<TurboLink href={routes.deploy(agent.id)} />}
          >
            <Icons.Send aria-hidden />
            {t("agents.deploy.nav")}
          </DropdownMenuItem>
          {canPause && agent.status === "active" && (
            <DropdownMenuItem onClick={() => setIsPausing(true)}>
              <Icons.Pause aria-hidden />
              {t("agents.pause.action")}
            </DropdownMenuItem>
          )}
        </RowMenu>
        {isPausing && (
          <PauseAgentDialog
            agent={{ id: agent.id, name }}
            onClose={() => setIsPausing(false)}
          />
        )}
      </RecordActions>
    </RecordRow>
  );
}

function useActivityText(activity: AgentActivity) {
  const { i18n } = useTranslation("dashboard");
  const stats = activity.state === "ready" ? activity.stats : undefined;
  // An agent without a row of its own had no conversation.
  const count = stats?.conversations ?? 0;
  return {
    stats,
    count,
    conversations: formatCount(count, i18n.language),
    answered:
      stats && stats.aiReplies > 0
        ? new Intl.NumberFormat(i18n.language, {
            style: "percent",
            numberingSystem: "latn",
          }).format(1 - stats.unanswered / stats.aiReplies)
        : null,
  };
}

/** The numbers on a phone, in one line under the name. */
function PhoneActivity({ activity }: { activity: AgentActivity }) {
  const { t } = useTranslation("dashboard");
  const { count, conversations, answered } = useActivityText(activity);
  if (activity.state === "loading") {
    return <Skeleton className="mt-1 h-3.5 w-32 md:hidden" />;
  }
  return (
    <span className="text-muted-foreground text-[0.8125rem] tabular-nums md:hidden">
      {activity.state === "failed"
        ? t("agents.activityUnavailable")
        : [
            t("agents.stats.conversationCount", {
              count,
              formatted: conversations,
            }),
            answered && t("agents.stats.answeredShare", { share: answered }),
          ]
            .filter(Boolean)
            .join(" · ")}
    </span>
  );
}

function ActivityCells({
  activity,
  status,
}: {
  activity: AgentActivity;
  status: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const { stats, conversations, answered } = useActivityText(activity);
  const last = stats?.lastConversationAt;
  const isLoading = activity.state === "loading";
  const wait = <Skeleton className="h-4 w-10 md:ms-auto" />;

  /** On a phone the status stands over the date, away from the numbers. */
  const phoneStatus = (
    <AgentStatusDot
      status={status}
      className="text-foreground flex text-[0.8125rem] md:hidden"
    />
  );
  // One width for every row on a phone, so the dots share one line.
  const endClass =
    "max-md:w-24 max-md:self-start max-md:pt-0.5 max-md:text-start max-md:text-[0.8125rem]";

  if (activity.state === "failed") {
    return (
      <RecordCell
        phone="end"
        className={cn(endClass, "md:max-lg:whitespace-normal lg:col-span-3")}
      >
        {phoneStatus}
        <span className="max-md:hidden">{t("agents.activityUnavailable")}</span>
      </RecordCell>
    );
  }

  return (
    <>
      <RecordCell
        label={t("agents.stats.conversations")}
        className={NUMBER_CLASS}
      >
        {isLoading ? wait : conversations}
      </RecordCell>
      <RecordCell label={t("agents.stats.answerRate")} className={NUMBER_CLASS}>
        {isLoading ? wait : (answered ?? <EmptyValue />)}
      </RecordCell>
      <RecordCell
        phone="end"
        label={t("agents.stats.lastActivity")}
        className={endClass}
      >
        {phoneStatus}
        {isLoading ? (
          wait
        ) : last ? (
          // Visual captures mask the whole width, not the box of the date:
          // they swap the date for a fixed text after it painted, and a
          // narrower box would leave the old date's ink beside it.
          <span data-volatile className="block">
            <time
              dateTime={last}
              title={formatDateTime(last, i18n.language)}
              // The server's clock and place are not the reader's.
              suppressHydrationWarning
              className="inline-block first-letter:uppercase"
            >
              {formatRelativeTime(last, i18n.language)}
            </time>
          </span>
        ) : (
          <EmptyValue />
        )}
      </RecordCell>
    </>
  );
}

/** A short line where a number would be, so an empty cell is not a missing one. */
function EmptyValue() {
  return (
    <>
      <Icons.Minus aria-hidden className="inline size-3 max-md:hidden" />
      <NotProvided />
    </>
  );
}

/** The list while it loads, row for row in its final shape. */
export function AgentsListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <RecordList
      aria-hidden
      columns="var(--agent-columns)"
      isLastAtEnd
      headers={useHeaders()}
      className={LIST_CLASS}
    >
      {Array.from({ length: rows }, (_, index) => (
        <RecordRow key={index} className={ROW_CLASS}>
          <div className="flex min-w-0 items-center gap-3">
            <Skeleton className="size-9 shrink-0 rounded-full" />
            <div className={cn(NAME_CLASS, "gap-1.5")}>
              <Skeleton className={cn("h-4", index % 2 ? "w-36" : "w-28")} />
              <Skeleton className="h-3 w-48 max-w-full" />
            </div>
          </div>
          <RecordCell>
            <Skeleton className="h-4 w-14" />
          </RecordCell>
          <RecordCell className="max-xl:hidden">
            <Skeleton className="h-4 w-24" />
          </RecordCell>
          <RecordCell className={NUMBER_CLASS}>
            <Skeleton className="ms-auto h-4 w-8" />
          </RecordCell>
          <RecordCell className={NUMBER_CLASS}>
            <Skeleton className="ms-auto h-4 w-10" />
          </RecordCell>
          <RecordCell
            phone="end"
            className="max-md:w-24 max-md:self-start max-md:pt-0.5"
          >
            <Skeleton className="h-4 w-16 md:ms-auto" />
          </RecordCell>
        </RecordRow>
      ))}
    </RecordList>
  );
}
