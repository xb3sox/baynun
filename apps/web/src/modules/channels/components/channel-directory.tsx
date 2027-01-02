"use client";

import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Badge } from "@workspace/ui-web/badge";
import { RetryButton } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordActions,
  RecordCell,
  RecordLink,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { appConfig } from "~/config/app";
import { agentDomainsQuery } from "~/modules/agents/hooks/use-missing-address";
import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { channels } from "../lib/api";
import { channelId, CHANNELS } from "../lib/channel-route";
import {
  channelStatus,
  connectionState,
  helpdeskState,
  signedInState,
  voiceItemState,
} from "../lib/channel-status";
import { isMailboxProviderReady } from "../lib/mailboxes";
import { isPublicHttpsUrl, whatsappView } from "../lib/state";
import { AgentNotLive } from "./agent-not-live";
import { CHANNEL_ICONS, RowsSkeleton, STATE_TONES } from "./channel-page";

import type { ChannelKey } from "../lib/channel-route";
import type { ChannelStatus, ItemState } from "../lib/channel-status";
import type { AgentOption } from "./agent-not-live";

type Group = "connected" | "unknown" | "add" | "helpdesk" | "unavailable";
const GROUPS: readonly Group[] = [
  "connected",
  // Not loaded: it may well be connected already.
  "unknown",
  "add",
  "helpdesk",
  "unavailable",
];

interface Row {
  key: ChannelKey;
  group: Group;
  /** "Setting up", unless the channel says what it waits for. */
  waiting?: string;
  status: ChannelStatus | "soon" | "agents" | "error";
  /** What is connected, in place of the channel's one line. */
  detail?: React.ReactNode;
  /** Who answers there, when that is one agent. */
  agent?: string | undefined;
  /** Who should answer there and does not: a draft, paused or archived one. */
  notLive?: AgentOption | undefined;
  retry?: (() => Promise<unknown>) | undefined;
}

interface Source {
  organizationId: string;
  agents: readonly AgentOption[];
  agentsPending: boolean;
  nameOf: (agentId: string) => string | undefined;
  isWhatsAppOn: boolean;
  isMailboxOn: boolean;
}

/** What a second, third... thing on a channel is called: "and 1 more". */
const OTHERS = {
  whatsapp: "channels.row.others.number",
  voice: "channels.row.others.number",
  email: "channels.row.others.address",
  metaPages: "channels.row.others.page",
  telegram: "channels.row.others.bot",
  chatwoot: "channels.row.others.bot",
  website: "channels.row.others.bot",
  helpdesk: "channels.row.others.bot",
} as const satisfies Record<ChannelKey, string>;

/** What is connected on each channel, from the calls the pages already make. */
function useChannelRows({
  organizationId,
  agents,
  agentsPending,
  nameOf,
  isWhatsAppOn,
  isMailboxOn,
}: Source): Row[] | null {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const whatsapp = useQuery({
    ...channels.queries.connections(organizationId),
    enabled: isWhatsAppOn,
  });
  const email = useQuery(channels.queries.emailInboxes(organizationId));
  const mailboxes = useQuery({
    ...channels.queries.mailboxes(organizationId),
    enabled: isMailboxOn,
  });
  const telegram = useQuery(channels.queries.telegramBots(organizationId));
  const voice = useQuery(channels.queries.voiceNumbers(organizationId));
  const meta = useQuery(channels.queries.metaPages(organizationId));
  const chatwoot = useQuery(channels.queries.chatwootBots(organizationId));
  const helpdesk = useQuery(channels.queries.helpdesk(organizationId));
  const sites = useQueries({
    queries: agents.map(({ id }) => agentDomainsQuery(organizationId, id)),
  });
  const agentsKey = ["agents", organizationId, "names"];
  const [now] = useState(() => Date.now());

  const isLoading =
    agentsPending ||
    sites.some((site) => site.isLoading) ||
    [
      whatsapp,
      email,
      mailboxes,
      telegram,
      voice,
      meta,
      chatwoot,
      helpdesk,
    ].some((query) => query.isLoading);
  if (isLoading) return null;

  /** What is connected, by name: "+966112345678 and 1 more". */
  const named = (key: ChannelKey, items: readonly { name: string }[]) => {
    const [first] = items;
    if (!first) return undefined;
    return (
      <>
        <bdi className="truncate" title={first.name}>
          {first.name}
        </bdi>
        {items.length > 1 ? (
          <span className="shrink-0">
            {t(OTHERS[key], { count: items.length - 1 })}
          </span>
        ) : null}
      </>
    );
  };
  const soleAgent = (items: readonly { agentId?: string }[]) => {
    const id = items[0]?.agentId;
    return id && items.every((item) => item.agentId === id)
      ? nameOf(id)
      : undefined;
  };

  const row = (
    key: ChannelKey,
    query: { isError: boolean; refetch: () => Promise<unknown> },
    items: readonly { state: ItemState; name: string; agentId?: string }[],
    canConnect: boolean,
    group: Group = "add",
  ): Row => {
    if (query.isError) {
      return {
        key,
        group: "unknown",
        status: "error",
        retry: () => query.refetch(),
      };
    }
    const status = channelStatus(
      items.map((item) => item.state),
      canConnect,
    );
    return {
      key,
      status,
      group: items.length
        ? "connected"
        : status === "unavailable"
          ? "unavailable"
          : group,
      detail: named(key, items),
      agent: soleAgent(items),
      notLive: agents.find(
        ({ id, isLive }) =>
          isLive === false && items.some(({ agentId }) => agentId === id),
      ),
    };
  };

  // The chat opens only on an allowed address: without one it is nowhere yet.
  const onSites = sites.filter((site) => site.data?.domains.length).length;
  const failedSites = sites.filter((site) => site.isError);
  const areAgentsUnknown =
    queryClient.getQueryState(agentsKey)?.status === "error";
  const website: Row =
    areAgentsUnknown || failedSites.length
      ? {
          key: "website",
          group: "unknown",
          status: "error",
          retry: () =>
            areAgentsUnknown
              ? queryClient.refetchQueries({ queryKey: agentsKey })
              : Promise.all(failedSites.map((site) => site.refetch())),
        }
      : onSites
        ? {
            key: "website",
            group: "connected",
            status: "agents",
            detail: t("channels.row.agents", { count: onSites }),
          }
        : { key: "website", group: "add", status: "connect" };

  const whatsappRow: Row = isWhatsAppOn
    ? {
        ...row(
          "whatsapp",
          whatsapp,
          whatsappView(isWhatsAppOn, whatsapp.data).connections.map((item) => ({
            state: connectionState(item.status),
            name: item.displayPhoneNumber ?? item.phoneNumberId,
            agentId: item.agentId,
          })),
          true,
        ),
        waiting: t("channels.status.pending"),
      }
    : { key: "whatsapp", group: "unavailable", status: "soon" };

  const boxes = mailboxes.data?.mailboxes ?? [];
  const inboxes = email.data?.inboxes ?? [];
  const emailItems = [
    ...boxes.map((item) => ({
      state: signedInState(item),
      name: item.accountEmail,
    })),
    // A mailbox has its own inbox under the same address: count it once.
    ...inboxes
      .filter((item) => !boxes.some((b) => b.accountEmail === item.address))
      .map((item) => ({
        state: connectionState(item.status),
        name: item.address,
        agentId: item.agentId,
      })),
  ];

  const desk = helpdesk.data?.connection;
  const isTelegramReachable =
    telegram.data?.webhookConfigured !== false &&
    isPublicHttpsUrl(appConfig.url);

  return [
    website,
    whatsappRow,
    row(
      "email",
      email,
      emailItems,
      email.data?.inboundConfigured !== false ||
        isMailboxProviderReady(mailboxes.data),
    ),
    row(
      "telegram",
      telegram,
      (telegram.data?.bots ?? []).map((bot) => ({
        state: isTelegramReachable
          ? connectionState(
              bot.status === "connected" ? "connected" : "pending",
            )
          : "attention",
        name: bot.botUsername ? `@${bot.botUsername}` : "",
        agentId: bot.agentId,
      })),
      isTelegramReachable,
    ),
    {
      ...row(
        "voice",
        voice,
        (voice.data?.numbers ?? []).map((number) => ({
          state: voiceItemState(number, now),
          name: number.phoneNumber,
          agentId: number.agentId,
        })),
        voice.data?.providersConfigured !== false,
      ),
      waiting: t("channels.voice.awaitingCode"),
    },
    row(
      "metaPages",
      meta,
      (meta.data?.pages ?? []).map((page) => ({
        state: signedInState(page),
        name: page.pageName ?? page.pageId,
        agentId: page.agentId,
      })),
      meta.data?.oauthConfigured === true ||
        meta.data?.simulatorEnabled === true,
    ),
    {
      ...row(
        "helpdesk",
        helpdesk,
        desk ? [{ state: helpdeskState(desk), name: desk.accountId }] : [],
        true,
        "helpdesk",
      ),
      waiting: t("channels.helpdesk.setupUnfinished"),
    },
    row(
      "chatwoot",
      chatwoot,
      (chatwoot.data?.bots ?? []).map((bot) => ({
        state: connectionState(bot.status),
        name: bot.baseUrl.replace(/^https?:\/\//, ""),
        agentId: bot.agentId,
      })),
      true,
      "helpdesk",
    ),
  ];
}

/**
 * The channels, besides the website and WhatsApp, that are connected or can be
 * now: what this list shows above "Coming soon". Null while it loads.
 */
export function useOpenChannels(
  organizationId: string,
  isMailboxOn: boolean,
): ChannelKey[] | null {
  const rows = useChannelRows({
    organizationId,
    agents: [],
    agentsPending: false,
    nameOf: () => undefined,
    isWhatsAppOn: false,
    isMailboxOn,
  });
  return (
    rows &&
    CHANNELS.filter(
      (key) =>
        key !== "website" &&
        key !== "whatsapp" &&
        rows.some(
          ({ key: rowKey, group }) =>
            rowKey === key && group !== "unavailable" && group !== "unknown",
        ),
    )
  );
}

/** Every way customers can write in: what is connected first. */
export function ChannelDirectory({
  focus,
  ...source
}: Source & {
  /** The channel just left: focus goes back to its row. */
  focus: ChannelKey | null;
}) {
  const { t } = useTranslation("dashboard");
  const rows = useChannelRows(source);
  const isReady = rows !== null;
  // One failed check says so in its row; more than one is one notice.
  const failed = rows?.filter((row) => row.retry) ?? [];
  const isOneNotice = failed.length > 1;

  useEffect(() => {
    if (!focus || !isReady) return;
    document
      .querySelector<HTMLAnchorElement>(`a[href="#${channelId(focus)}"]`)
      ?.focus();
  }, [focus, isReady]);

  return (
    <ChannelsFrame>
      {rows ? (
        <>
          {isOneNotice ? (
            <LoadErrorRow
              title={t("channels.checkFailed")}
              retryLabel={t("channels.retry")}
              onRetry={() =>
                Promise.all(failed.map(async (row) => row.retry?.()))
              }
            />
          ) : null}
          <nav aria-label={t("channels.directory")} className="contents">
            {GROUPS.map((group) => {
              const inGroup = rows.filter((row) => row.group === group);
              if (!inGroup.length) return null;
              return (
                <section key={group} className="flex flex-col gap-2">
                  <h2 className="text-base font-semibold">
                    {t(`channels.groups.${group}`)}
                  </h2>
                  <RecordList columns="minmax(0,1fr) auto 1rem">
                    {inGroup
                      .toSorted(
                        (a, b) =>
                          CHANNELS.indexOf(a.key) - CHANNELS.indexOf(b.key),
                      )
                      .map((row) => (
                        <DirectoryRow
                          key={row.key}
                          row={isOneNotice ? { ...row, retry: undefined } : row}
                        />
                      ))}
                  </RecordList>
                </section>
              );
            })}
          </nav>
        </>
      ) : (
        <RowsSkeleton rows={8} className="h-16" />
      )}
    </ChannelsFrame>
  );
}

export function ChannelsFrame({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation("dashboard");
  return (
    <div className="flex w-full max-w-180 min-w-0 flex-col gap-6">
      <SettingsHeading
        title={t("channels.title")}
        description={t("channels.description")}
      />
      {children}
    </div>
  );
}

/** One line per fact on a phone: its name, what is connected, how it goes. */
function DirectoryRow({ row }: { row: Row }) {
  const Icon = CHANNEL_ICONS[row.key];
  const { t } = useTranslation("dashboard");
  const arrow = (
    <Icons.ChevronRight
      aria-hidden
      className="text-muted-foreground size-4 shrink-0 rtl:-scale-x-100"
    />
  );
  const state = <RowState status={row.status} waiting={row.waiting} />;
  // With something connected, its state has a line of its own on a phone.
  const isSoon = row.group === "unavailable";
  const hasStateLine = row.group === "connected" && row.status !== "agents";
  return (
    <RecordRow className="min-h-16 md:min-h-16">
      <div className="flex min-w-0 items-center gap-3">
        <Icon aria-hidden className="text-muted-foreground size-4 shrink-0" />
        <div className="flex min-w-0 flex-col">
          <RecordLink
            render={<HashLink href={`#${channelId(row.key)}`} />}
            className={cn(
              "max-md:overflow-visible max-md:whitespace-normal",
              // Quieter than what works, by colour that still reads well.
              isSoon && "text-muted-foreground font-normal",
            )}
          >
            {t(`channels.${row.key}.title`)}
          </RecordLink>
          <span className="text-muted-foreground flex min-w-0 gap-1">
            {row.retry
              ? t("channels.row.checkFailed")
              : (row.detail ?? t(`channels.short.${row.key}`))}
            {row.agent ? (
              <span className="flex min-w-0 shrink-0 gap-1 max-md:hidden">
                <span aria-hidden>·</span>
                <bdi className="max-w-48 truncate">{row.agent}</bdi>
              </span>
            ) : null}
          </span>
          {hasStateLine ? (
            <span className="text-muted-foreground flex min-w-0 items-center gap-1.5 md:hidden">
              {row.agent ? (
                <>
                  <bdi className="truncate">{row.agent}</bdi>
                  <span aria-hidden>·</span>
                </>
              ) : null}
              <span className="shrink-0">{state}</span>
            </span>
          ) : null}
        </div>
      </div>
      {row.retry ? (
        <RecordActions>
          <RetryButton label={t("channels.retry")} onRetry={row.retry} />
        </RecordActions>
      ) : (
        <RecordCell
          phone="end"
          className="flex items-center justify-end gap-2 text-end"
        >
          <span className={hasStateLine ? "max-md:hidden" : undefined}>
            {state}
          </span>
          <span className="md:hidden">{arrow}</span>
        </RecordCell>
      )}
      <RecordCell>{arrow}</RecordCell>
      {row.notLive ? (
        <AgentNotLive
          agents={[row.notLive]}
          agentId={row.notLive.id}
          kind={row.key === "voice" ? "calls" : "messages"}
          className="pointer-events-none ps-7"
        />
      ) : null}
    </RecordRow>
  );
}

/** A plain link: the router's link does not fire `hashchange`. */
function HashLink({ children, ...props }: React.ComponentProps<"a">) {
  return <a {...props}>{children}</a>;
}

function RowState({
  status,
  waiting,
}: Pick<Row, "status"> & { waiting: string | undefined }) {
  const { t } = useTranslation("dashboard");
  if (status === "agents" || status === "error") return null;
  if (status === "unavailable" || status === "soon") {
    return (
      <Badge variant="outline" className="text-muted-foreground font-normal">
        {t("channels.whatsapp.soon")}
      </Badge>
    );
  }
  if (status === "connect") {
    return (
      <span className="text-primary font-medium">
        {t("channels.row.connect")}
      </span>
    );
  }
  const words = {
    attention: t("channels.row.attention"),
    waiting: waiting ?? t("channels.telegram.pending"),
    connected: t("channels.status.connected"),
    paused: t("channels.status.disabled"),
  } satisfies Record<ItemState, string>;
  return (
    <StatusDot tone={STATE_TONES[status]} className="text-foreground">
      {words[status]}
    </StatusDot>
  );
}
