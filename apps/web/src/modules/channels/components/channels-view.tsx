"use client";

import { useQuery } from "@tanstack/react-query";

import { Flag, isFlagEnabled } from "@workspace/flags";
import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Badge } from "@workspace/ui-web/badge";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { appConfig } from "~/config/app";
import { pathsConfig } from "~/config/paths";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";
import { SettingsTabsSlot } from "~/modules/common/layout/dashboard/settings-tabs";
import { useSelectedParam } from "~/modules/common/records/use-selected-param";
import { useAgents } from "~/modules/common/records/use-workspace-lookups";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { formatRelativeTime } from "~/modules/inbox/lib/format";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { channels } from "../lib/api";
import { buildWebhookUrl, canManageChannels, whatsappView } from "../lib/state";
import { AgentNotLive } from "./agent-not-live";
import { CampaignsCard } from "./campaigns-card";
import { ChatwootBotsCard } from "./chatwoot-bots-card";
import { ConnectSheet } from "./connect-sheet";
import { ModeBadge, StatusBadge } from "./connection-badges";
import { ConnectionSheet } from "./connection-sheet";
import { EmailInboxesCard } from "./email-inboxes-card";
import { EventSendsPanel } from "./event-sends-panel";
import { HelpdeskCard } from "./helpdesk-card";
import { MetaPagesCard } from "./meta-pages-card";
import { SimulatorPanel } from "./simulator-panel";
import { StuckSendsPanel } from "./stuck-sends-panel";
import { TelegramBotsCard } from "./telegram-bots-card";
import { VoiceNumbersCard } from "./voice-numbers-card";

import type { Connection } from "../lib/api";
import type { AgentOption } from "./agent-not-live";

const WEBHOOK_URL = buildWebhookUrl(appConfig.url);

export function ChannelsView() {
  const { activeOrganization, activeMember } = useActiveOrganization();
  if (!activeOrganization) return <ViewSkeleton />;
  return (
    <Channels
      organizationId={activeOrganization.id}
      organizationSlug={activeOrganization.slug}
      roleKnown={!!activeMember}
      canManage={canManageChannels(activeMember?.role)}
    />
  );
}

function ViewSkeleton() {
  // The settings tabs stay usable while the workspace loads (#292).
  return (
    <div className="flex w-full flex-col gap-4">
      <Skeleton aria-hidden className="h-8 w-48" />
      <SettingsTabsSlot />
      <div aria-hidden="true" className="flex flex-col gap-4">
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-56 w-full" />
      </div>
    </div>
  );
}

function Channels({
  organizationId,
  organizationSlug,
  roleKnown,
  canManage,
}: {
  organizationId: string;
  organizationSlug: string;
  roleKnown: boolean;
  canManage: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const connect = useSelectedParam("connect");
  const manage = useSelectedParam("connection");
  const {
    agents,
    nameOf,
    isPending: agentsPending,
  } = useAgents(organizationId);
  const routes = pathsConfig.dashboard.organization(organizationSlug);
  // Beta (#849): WhatsApp shows as "coming soon" until its flag is on.
  const isWhatsAppOn = isFlagEnabled(Flag.WHATSAPP_CONNECT);

  const query = useQuery({
    ...channels.queries.connections(organizationId),
    enabled: canManage && isWhatsAppOn,
  });
  // Not query.data: other views cache this key without the flag.
  const whatsapp = whatsappView(isWhatsAppOn, query.data);
  const connections = whatsapp.connections;
  const directory = [
    "website",
    "whatsapp",
    "email",
    "telegram",
    "voice",
    "metaPages",
    "chatwoot",
    "helpdesk",
  ] as const;

  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <SettingsHeading
        title={t("channels.title")}
        description={t("channels.description")}
      />

      <nav
        aria-label={t("channels.directory")}
        className="flex flex-wrap gap-2"
      >
        {directory.map((key) => (
          <a
            key={key}
            href={`#channel-${key}`}
            className="bg-muted hover:bg-accent hover:text-accent-foreground flex min-h-11 items-center gap-1 rounded-lg px-3 text-sm font-medium"
          >
            {t(`channels.${key}.title`)}
            {key === "whatsapp" && !isWhatsAppOn && (
              <span className="text-muted-foreground text-xs">
                {" "}
                · {t("channels.whatsapp.soon")}
              </span>
            )}
          </a>
        ))}
      </nav>
      <SettingsCard id="channel-website" tabIndex={-1} className="scroll-mt-20">
        <SettingsCardHeader>
          <SettingsCardTitle>{t("channels.website.title")}</SettingsCardTitle>
          <SettingsCardDescription>
            {t("channels.website.description")}
          </SettingsCardDescription>
        </SettingsCardHeader>
        <SettingsCardContent>
          {agentsPending ? (
            <Skeleton className="h-12 w-full" />
          ) : agents.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {t("channels.website.empty")}{" "}
              <Link
                href={routes.agents.index}
                className="inline-flex min-h-6 items-center underline"
              >
                {t("channels.website.createAgent")}
              </Link>
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {agents.map((agent) => (
                <li
                  key={agent.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2 ps-3"
                >
                  <div className="flex min-w-0 flex-col gap-1">
                    <span dir="auto" className="truncate font-medium">
                      {agent.name}
                    </span>
                    <AgentNotLive
                      agents={agents}
                      agentId={agent.id}
                      kind="website"
                    />
                  </div>
                  <Link
                    href={routes.agents.deploy(agent.id)}
                    className={buttonVariants({
                      variant: "outline",
                      size: "sm",
                    })}
                    aria-label={t("channels.website.openDeployFor", {
                      name: agent.name,
                    })}
                  >
                    {t("channels.website.openDeploy")}
                    <Icons.ArrowUpRight
                      aria-hidden="true"
                      className="rtl:-scale-x-100"
                    />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </SettingsCardContent>
      </SettingsCard>

      <SettingsCard
        id="channel-whatsapp"
        tabIndex={-1}
        className="scroll-mt-20"
      >
        <SettingsCardHeader>
          <SettingsCardTitle className="flex flex-wrap items-center gap-2">
            {t("channels.whatsapp.title")}
            {isWhatsAppOn ? null : (
              <Badge variant="secondary">{t("channels.whatsapp.soon")}</Badge>
            )}
          </SettingsCardTitle>
          <SettingsCardDescription>
            {isWhatsAppOn
              ? t("channels.whatsapp.description")
              : t("channels.whatsapp.soonBody")}
          </SettingsCardDescription>
        </SettingsCardHeader>
        {isWhatsAppOn ? (
          <SettingsCardContent className="flex flex-col gap-4">
            {canManage && connections.length > 0 ? (
              <div>
                <Link
                  href={connect.hrefFor("1")}
                  scroll={false}
                  className={buttonVariants({ size: "sm" })}
                >
                  <Icons.Plus aria-hidden="true" />
                  {t("channels.whatsapp.connect")}
                </Link>
              </div>
            ) : null}
            <Alert role="note">
              <Icons.Info aria-hidden="true" />
              <AlertTitle>{t("channels.honesty.title")}</AlertTitle>
              <AlertDescription>{t("channels.honesty.body")}</AlertDescription>
            </Alert>

            {!roleKnown ? (
              <Skeleton className="h-20 w-full" />
            ) : !canManage ? (
              <p className="text-muted-foreground text-sm">
                {t("channels.whatsapp.restrictedBody")}
              </p>
            ) : query.isPending ? (
              <div className="flex flex-col gap-2" aria-hidden="true">
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
              </div>
            ) : query.isError ? (
              <LoadErrorRow
                title={t("channels.whatsapp.loadError")}
                retryLabel={t("channels.retry")}
                onRetry={() => void query.refetch()}
              />
            ) : connections.length === 0 ? (
              <EmptyWhatsApp connectHref={connect.hrefFor("1")} />
            ) : (
              <ul
                aria-label={t("channels.whatsapp.listLabel")}
                className="flex flex-col gap-2"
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
              </ul>
            )}
          </SettingsCardContent>
        ) : null}
      </SettingsCard>

      {canManage && connections.length > 0 ? (
        <CampaignsCard
          organizationId={organizationId}
          connections={connections}
        />
      ) : null}

      <EmailInboxesCard
        organizationId={organizationId}
        publicUrl={appConfig.url}
        roleKnown={roleKnown}
        canManage={canManage}
        agents={agents}
        agentsReady={!agentsPending}
        nameOf={nameOf}
      />

      <TelegramBotsCard
        organizationId={organizationId}
        publicUrl={appConfig.url}
        roleKnown={roleKnown}
        canManage={canManage}
        agents={agents}
        agentsReady={!agentsPending}
        nameOf={nameOf}
      />

      <VoiceNumbersCard
        organizationId={organizationId}
        roleKnown={roleKnown}
        canManage={canManage}
        agents={agents}
        agentsReady={!agentsPending}
        nameOf={nameOf}
      />

      <MetaPagesCard
        organizationId={organizationId}
        roleKnown={roleKnown}
        canManage={canManage}
        agents={agents}
        agentsReady={!agentsPending}
        nameOf={nameOf}
      />

      <ChatwootBotsCard
        organizationId={organizationId}
        publicUrl={appConfig.url}
        roleKnown={roleKnown}
        canManage={canManage}
        agents={agents}
        agentsReady={!agentsPending}
        nameOf={nameOf}
      />

      <HelpdeskCard
        organizationId={organizationId}
        publicUrl={appConfig.url}
        roleKnown={roleKnown}
        canManage={canManage}
      />

      {canManage && connections.length > 0 ? (
        <StuckSendsPanel
          organizationId={organizationId}
          organizationSlug={organizationSlug}
          connections={connections}
        />
      ) : null}

      {canManage && connections.length > 0 ? (
        <EventSendsPanel
          organizationId={organizationId}
          organizationSlug={organizationSlug}
          connections={connections}
        />
      ) : null}

      {canManage && whatsapp.simulatorEnabled ? (
        <SimulatorPanel
          organizationId={organizationId}
          organizationSlug={organizationSlug}
          connections={connections}
        />
      ) : null}

      {canManage && isWhatsAppOn ? (
        <>
          <ConnectSheet
            organizationId={organizationId}
            organizationSlug={organizationSlug}
            open={connect.selected === "1"}
            agents={agents}
            agentsReady={!agentsPending}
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
    </div>
  );
}

function EmptyWhatsApp({ connectHref }: { connectHref: string }) {
  const { t } = useTranslation("dashboard");
  return (
    <div className="flex flex-col gap-4 rounded-lg border border-dashed p-4">
      <div className="flex flex-col gap-1">
        <h3 className="font-semibold">{t("channels.whatsapp.emptyTitle")}</h3>
        <p className="text-muted-foreground text-sm">
          {t("channels.whatsapp.emptyBody")}
        </p>
      </div>
      <ul className="flex flex-col gap-3 text-sm">
        <li className="flex flex-col gap-0.5">
          <span className="font-medium">
            {t("channels.whatsapp.waySandboxTitle")}
          </span>
          <span className="text-muted-foreground">
            {t("channels.whatsapp.waySandboxBody")}
          </span>
        </li>
        <li className="flex flex-col gap-0.5">
          <span className="font-medium">
            {t("channels.whatsapp.wayLiveTitle")}
          </span>
          <span className="text-muted-foreground">
            {t("channels.whatsapp.wayLiveBody")}
          </span>
        </li>
      </ul>
      <div>
        <Link
          href={connectHref}
          scroll={false}
          className={buttonVariants({ size: "sm" })}
        >
          <Icons.Plus aria-hidden="true" />
          {t("channels.whatsapp.connect")}
        </Link>
      </div>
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
    <li className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <bdi dir="ltr" className="font-medium">
            {label}
          </bdi>
          <ModeBadge sandbox={connection.sandbox} />
          <StatusBadge status={connection.status} />
        </div>
        <p className="text-muted-foreground text-sm">
          {t("channels.whatsapp.routedTo")}{" "}
          <Link
            href={agentHref}
            dir="auto"
            className="text-foreground underline"
          >
            {agentName ?? t("channels.whatsapp.unknownAgent")}
          </Link>
          {" · "}
          {t("channels.whatsapp.added", {
            time: formatRelativeTime(connection.createdAt, i18n.language),
          })}
        </p>
        <AgentNotLive
          agents={agents}
          agentId={connection.agentId}
          kind="messages"
        />
      </div>
      <Link
        href={manageHref}
        scroll={false}
        className={buttonVariants({ variant: "outline", size: "sm" })}
        aria-label={t("channels.whatsapp.manageFor", { name: label })}
      >
        {t("channels.whatsapp.manage")}
      </Link>
    </li>
  );
}
