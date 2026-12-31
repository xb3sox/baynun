"use client";

import Link from "next/link";
import { useState } from "react";

import { Flag, isFlagEnabled } from "@workspace/flags";
import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Segmented } from "@workspace/ui-web/segmented";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { claims } from "~/config/claims";
import { pathsConfig } from "~/config/paths";
import { useOpenChannels } from "~/modules/channels/components/channel-directory";
import {
  SettingsCard,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { CopyRow } from "~/modules/common/records/copy-row";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { DEPLOY_CHANNELS, deployChannelFromHash } from "../lib/deploy";
import { DeployChannelsCard } from "./deploy-channels-card";
import { DeployWebsite } from "./deploy-website";

import type { DeployChannel } from "../lib/deploy";

/** Putting the agent where customers are, one channel at a time. */
export function DeployInstall({
  orgId,
  agentId,
  isPublished,
  snippet,
  chatUrl,
  canEdit,
  isAdmin,
  isMailboxOn,
}: {
  orgId: string;
  agentId: string;
  isPublished: boolean;
  snippet: string;
  chatUrl: string;
  canEdit: boolean;
  isAdmin: boolean;
  isMailboxOn: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const [channel, setChannel] = useState<DeployChannel>(() =>
    deployChannelFromHash(window.location.hash),
  );

  return (
    <div className="flex flex-col gap-6">
      {!isPublished && (
        <Alert variant="primary">
          <Icons.Info aria-hidden />
          <AlertTitle>{t("agents.deploy.unpublishedTitle")}</AlertTitle>
          <AlertDescription>
            {t("agents.deploy.unpublishedBody")}
          </AlertDescription>
        </Alert>
      )}
      <Segmented
        label={t("agents.deploy.stepper.choose")}
        value={channel}
        onChange={setChannel}
        className="max-sm:w-full"
        options={DEPLOY_CHANNELS.map((id) => ({
          value: id,
          label: (
            <>
              {t(`agents.deploy.stepper.channels.${id}.name`)}
              {id === "whatsapp" && !claims.whatsappLive && (
                <span className="font-normal">
                  · {t("agents.deploy.stepper.comingSoon")}
                </span>
              )}
            </>
          ),
        }))}
      />
      {channel === "website" ? (
        <DeployWebsite
          orgId={orgId}
          agentId={agentId}
          snippet={snippet}
          canEdit={canEdit}
        />
      ) : channel === "link" ? (
        <CopyRow
          value={chatUrl}
          label={t("agents.deploy.hostedLinkLabel")}
          openHref={chatUrl}
          note={t("agents.deploy.stepper.linkVerify")}
        />
      ) : (
        <WhatsAppSection agentId={agentId} />
      )}
      {isAdmin && <OtherChannels orgId={orgId} isMailboxOn={isMailboxOn} />}
    </div>
  );
}

/** What else can be connected now: the Channels page's own answer. */
function OtherChannels({
  orgId,
  isMailboxOn,
}: {
  orgId: string;
  isMailboxOn: boolean;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const channels = useOpenChannels(orgId, isMailboxOn);
  return (
    <SettingsCard className="gap-3">
      <SettingsCardHeader>
        <SettingsCardTitle>{t("agents.deploy.other.title")}</SettingsCardTitle>
        {channels ? (
          channels.length > 0 && (
            <SettingsCardDescription>
              {t("agents.deploy.other.body", {
                channels: new Intl.ListFormat(i18n.language).format(
                  channels.map((key) => t(`channels.${key}.title`)),
                ),
              })}
            </SettingsCardDescription>
          )
        ) : (
          <Skeleton className="h-5 w-72 max-w-full" />
        )}
      </SettingsCardHeader>
      <Link
        href={
          pathsConfig.dashboard.organization(activeOrganization?.slug ?? "")
            .channels
        }
        className={buttonVariants({ variant: "outline", className: "w-fit" })}
      >
        {t("agents.deploy.other.open")}
      </Link>
    </SettingsCard>
  );
}

function WhatsAppSection({ agentId }: { agentId: string }) {
  const { t } = useTranslation("dashboard");
  // Beta (#849): no WhatsApp connect until its flag is on.
  const canConnect = isFlagEnabled(Flag.WHATSAPP_CONNECT);
  return (
    <div
      id="channels"
      tabIndex={-1}
      ref={focusChannelSection}
      className="flex scroll-mt-24 flex-col gap-3 text-sm outline-none"
    >
      {canConnect ? (
        <>
          {!claims.whatsappLive && (
            <p className="text-muted-foreground">
              {t("agents.deploy.stepper.whatsappSoon")}
            </p>
          )}
          <DeployChannelsCard agentId={agentId} />
        </>
      ) : (
        <p className="text-muted-foreground">
          {t("channels.whatsapp.soonBody")}
        </p>
      )}
    </div>
  );
}

function focusChannelSection(node: HTMLDivElement | null) {
  if (node && window.location.hash === "#channels") {
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: "start" });
  }
}
