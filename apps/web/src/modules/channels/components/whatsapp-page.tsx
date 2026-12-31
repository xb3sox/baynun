"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Badge } from "@workspace/ui-web/badge";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordActions,
  RecordCell,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { SegmentedLink, SegmentedLinks } from "@workspace/ui-web/segmented";

import { appConfig } from "~/config/app";
import { pathsConfig } from "~/config/paths";
import { useSelectedParam } from "~/modules/common/records/use-selected-param";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { formatRelativeTime } from "~/modules/inbox/lib/format";

import { channels } from "../lib/api";
import { buildWebhookUrl, whatsappView } from "../lib/state";
import { AgentNotLive } from "./agent-not-live";
import { CampaignsCard } from "./campaigns-card";
import { ChannelPage, RowsSkeleton } from "./channel-page";
import { ConnectSheet } from "./connect-sheet";
import { ModeBadge, StatusBadge } from "./connection-badges";
import { ConnectionSheet } from "./connection-sheet";
import { EventSendsPanel } from "./event-sends-panel";
import { SimulatorPanel } from "./simulator-panel";
import { StuckSendsPanel } from "./stuck-sends-panel";

import type { Connection } from "../lib/api";
import type { AgentOption } from "./agent-not-live";

const WEBHOOK_URL = buildWebhookUrl(appConfig.url);

type View = "numbers" | "campaigns" | "delivery" | "test";

export function WhatsAppPage({
  organizationId,
  organizationSlug,
  isWhatsAppOn,
  roleKnown,
  canManage,
  agents,
  agentsReady,
  nameOf,
}: {
  organizationId: string;
  organizationSlug: string;
  isWhatsAppOn: boolean;
  roleKnown: boolean;
  canManage: boolean;
  agents: readonly AgentOption[];
  agentsReady: boolean;
  nameOf: (agentId: string) => string | undefined;
}) {
  const { t } = useTranslation("dashboard");
  const connect = useSelectedParam("connect");
  const manage = useSelectedParam("connection");
  const view = useSelectedParam("view");
  const routes = pathsConfig.dashboard.organization(organizationSlug);
  const query = useQuery({
    ...channels.queries.connections(organizationId),
    enabled: canManage && isWhatsAppOn,
  });
  // Not query.data: other views cache this key without the flag.
  const whatsapp = whatsappView(isWhatsAppOn, query.data);
  const connections = whatsapp.connections;
  const hasNumbers = canManage && connections.length > 0;
  const views: View[] = [
    "numbers",
    ...(hasNumbers ? (["campaigns", "delivery"] as const) : []),
    ...(canManage && whatsapp.simulatorEnabled ? (["test"] as const) : []),
  ];
  const current = views.find((id) => id === view.selected) ?? "numbers";

  if (!isWhatsAppOn) {
    // Beta (#849): nothing but "coming soon" until the flag is on.
    return (
      <ChannelPage channel="whatsapp">
        <div className="flex flex-col items-start gap-2">
          <Badge variant="secondary">{t("channels.whatsapp.soon")}</Badge>
          <p className="text-muted-foreground text-sm">
            {t("channels.whatsapp.soonBody")}
          </p>
        </div>
      </ChannelPage>
    );
  }

  return (
    <ChannelPage
      channel="whatsapp"
      action={
        hasNumbers && current === "numbers" ? (
          <Link
            href={connect.hrefFor("1")}
            scroll={false}
            className={buttonVariants()}
          >
            <Icons.Plus aria-hidden="true" />
            {t("channels.whatsapp.connect")}
          </Link>
        ) : null
      }
    >
      {views.length > 1 ? (
        <SegmentedLinks
          label={t("channels.whatsapp.views.label")}
          className="self-start"
        >
          {views.map((id) => (
            <SegmentedLink
              key={id}
              isCurrent={id === current}
              render={<Link href={view.hrefFor(id)} scroll={false} />}
            >
              {t(`channels.whatsapp.views.${id}`)}
            </SegmentedLink>
          ))}
        </SegmentedLinks>
      ) : null}

      {current === "numbers" ? (
        <>
          <Alert role="note">
            <Icons.Info aria-hidden="true" />
            <AlertTitle>{t("channels.honesty.title")}</AlertTitle>
            <AlertDescription>{t("channels.honesty.body")}</AlertDescription>
          </Alert>
          {!roleKnown ? (
            <RowsSkeleton />
          ) : !canManage ? (
            <p className="text-muted-foreground text-sm">
              {t("channels.whatsapp.restrictedBody")}
            </p>
          ) : query.isPending ? (
            <RowsSkeleton />
          ) : query.isError ? (
            <LoadErrorRow
              title={t("channels.whatsapp.loadError")}
              retryLabel={t("channels.retry")}
              onRetry={() => query.refetch()}
            />
          ) : connections.length === 0 ? (
            <EmptyWhatsApp connectHref={connect.hrefFor("1")} />
          ) : (
            <RecordList
              columns="minmax(0,1.5fr) minmax(0,1fr) 9rem 6rem"
              headers={[
                t("channels.columns.number"),
                t("channels.columns.agent"),
                t("channels.columns.status"),
                null,
              ]}
              aria-label={t("channels.whatsapp.listLabel")}
            >
              {connections.map((connection) => (
                <ConnectionRow
                  key={connection.id}
                  connection={connection}
                  agentName={nameOf(connection.agentId)}
                  agents={agents}
                  agentHref={routes.agents.detail(connection.agentId)}
                  manageHref={manage.hrefFor(connection.id)}
                />
              ))}
            </RecordList>
          )}
        </>
      ) : null}

      {current === "campaigns" ? (
        <CampaignsCard
          organizationId={organizationId}
          connections={connections}
        />
      ) : null}
      {current === "delivery" ? (
        <>
          <StuckSendsPanel
            organizationId={organizationId}
            organizationSlug={organizationSlug}
            connections={connections}
          />
          <EventSendsPanel
            organizationId={organizationId}
            organizationSlug={organizationSlug}
            connections={connections}
          />
        </>
      ) : null}
      {current === "test" ? (
        <SimulatorPanel
          organizationId={organizationId}
          organizationSlug={organizationSlug}
          connections={connections}
        />
      ) : null}

      {canManage ? (
        <>
          <ConnectSheet
            organizationId={organizationId}
            organizationSlug={organizationSlug}
            open={connect.selected === "1"}
            agents={agents}
            agentsReady={agentsReady}
            webhookUrl={WEBHOOK_URL}
            onClose={connect.close}
          />
          <ConnectionSheet
            organizationId={organizationId}
            connectionId={manage.selected}
            agents={agents}
            webhookUrl={WEBHOOK_URL}
            onClose={manage.close}
          />
        </>
      ) : null}
    </ChannelPage>
  );
}

function EmptyWhatsApp({ connectHref }: { connectHref: string }) {
  const { t } = useTranslation("dashboard");
  const ways = [
    ["waySandboxTitle", "waySandboxBody"],
    ["wayLiveTitle", "wayLiveBody"],
  ] as const;
  return (
    <div className="bg-card flex flex-col items-start gap-4 rounded-xl border p-4 sm:p-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold">
          {t("channels.whatsapp.emptyTitle")}
        </h2>
        <p className="text-muted-foreground text-sm">
          {t("channels.whatsapp.emptyBody")}
        </p>
      </div>
      <ul className="flex flex-col gap-3 text-sm">
        {ways.map(([title, body]) => (
          <li key={title} className="flex flex-col gap-0.5">
            <span className="font-medium">
              {t(`channels.whatsapp.${title}`)}
            </span>
            <span className="text-muted-foreground">
              {t(`channels.whatsapp.${body}`)}
            </span>
          </li>
        ))}
      </ul>
      <Link href={connectHref} scroll={false} className={buttonVariants()}>
        <Icons.Plus aria-hidden="true" />
        {t("channels.whatsapp.connect")}
      </Link>
    </div>
  );
}

function ConnectionRow({
  connection,
  agentName,
  agents,
  agentHref,
  manageHref,
}: {
  connection: Connection;
  agentName: string | undefined;
  agents: readonly AgentOption[];
  agentHref: string;
  manageHref: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const label = connection.displayPhoneNumber ?? connection.phoneNumberId;
  return (
    <RecordRow>
      <div className="flex min-w-0 flex-col">
        <span className="flex items-center gap-2">
          <bdi dir="ltr" className="truncate font-medium">
            {label}
          </bdi>
          <ModeBadge sandbox={connection.sandbox} />
        </span>
        <span className="text-muted-foreground">
          {t("channels.whatsapp.added", {
            time: formatRelativeTime(connection.createdAt, i18n.language),
          })}
        </span>
      </div>
      <RecordCell phone="below" label={t("channels.columns.agent")}>
        <Link
          href={agentHref}
          dir="auto"
          className="relative z-1 underline underline-offset-4"
        >
          {agentName ?? t("channels.whatsapp.unknownAgent")}
        </Link>
      </RecordCell>
      <RecordCell phone="below">
        <StatusBadge status={connection.status} />
      </RecordCell>
      <RecordActions>
        <Link
          href={manageHref}
          scroll={false}
          className={buttonVariants({ variant: "ghost", size: "sm" })}
          aria-label={t("channels.whatsapp.manageFor", { name: label })}
        >
          {t("channels.whatsapp.manage")}
        </Link>
      </RecordActions>
      <AgentNotLive
        agents={agents}
        agentId={connection.agentId}
        kind="messages"
      />
    </RecordRow>
  );
}
