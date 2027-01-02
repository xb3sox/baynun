"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Flag, isFlagEnabled } from "@workspace/flags";

import { appConfig } from "~/config/app";
import { useAgents } from "~/modules/common/records/use-workspace-lookups";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import {
  channelFromHash,
  channelFromParams,
  channelId,
} from "../lib/channel-route";
import { canManageChannels } from "../lib/state";
import { ChannelDirectory, ChannelsFrame } from "./channel-directory";
import { RowsSkeleton } from "./channel-page";
import { ChatwootBotsCard } from "./chatwoot-bots-card";
import { EmailInboxesCard } from "./email-inboxes-card";
import { HelpdeskCard } from "./helpdesk-card";
import { MetaPagesCard } from "./meta-pages-card";
import { TelegramBotsCard } from "./telegram-bots-card";
import { VoiceNumbersCard } from "./voice-numbers-card";
import { WebsitePage } from "./website-page";
import { WhatsAppPage } from "./whatsapp-page";

import type { ChannelKey } from "../lib/channel-route";

/**
 * Which channel is open. A parameter or the `#channel-…` part opens one, and
 * it stays open while its cards clean their own parameters up. Only the back
 * link and the browser's Back close it.
 */
function useOpenChannel() {
  const searchParams = useSearchParams();
  const [state, setState] = useState<{
    /** Undefined until the address has been read. */
    open: ChannelKey | null | undefined;
    /** The channel just left. */
    last: ChannelKey | null;
  }>({ open: undefined, last: null });
  const fromParams = channelFromParams(searchParams);
  const query = searchParams.toString();
  const lastQuery = useRef(query);

  useLayoutEffect(() => {
    const show = (next: ChannelKey | null) =>
      setState((current) => ({
        open: next,
        last: next ? null : (current.open ?? null),
      }));
    show(
      channelFromParams(new URLSearchParams(window.location.search)) ??
        channelFromHash(window.location.hash),
    );
    const onHashChange = () => {
      const next = channelFromHash(window.location.hash);
      // Back on the list: nothing left in the address may reopen a channel.
      if (!next) {
        window.history.replaceState(null, "", window.location.pathname);
      }
      show(next);
    };
    // The side menu's own "Channels" link goes to this same page: it means
    // the list, and the router fires no `hashchange` for it.
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element).closest?.("a[href]");
      if (
        link instanceof HTMLAnchorElement &&
        !link.getAttribute("href")?.startsWith("#") &&
        link.pathname === window.location.pathname &&
        !link.search &&
        !link.hash &&
        event.button === 0 &&
        !(event.metaKey || event.ctrlKey || event.shiftKey)
      ) {
        show(null);
      }
    };
    window.addEventListener("hashchange", onHashChange);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("hashchange", onHashChange);
      document.removeEventListener("click", onClick, true);
    };
  }, []);

  const { open } = state;
  // A new parameter that names a channel opens it. One still in the address
  // after "back" must not: only a change counts.
  const [seenQuery, setSeenQuery] = useState(query);
  if (seenQuery !== query) {
    setSeenQuery(query);
    if (fromParams && open !== undefined && open !== fromParams) {
      setState({ open: fromParams, last: null });
    }
  }
  useEffect(() => {
    const isNewQuery = lastQuery.current !== query;
    lastQuery.current = query;
    if (fromParams) return;
    // Once a parameter changes, the address keeps the channel for a reload.
    // Only then: the browser's Back also renders here, and must not be undone.
    if (isNewQuery && open && window.location.hash !== `#${channelId(open)}`) {
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${window.location.search}#${channelId(open)}`,
      );
    }
  }, [fromParams, open, query]);

  return state;
}

export function ChannelsView({
  isMailboxOn = false,
}: {
  /** This deployment has Gmail and Outlook sign-in switched on. */
  isMailboxOn?: boolean;
}) {
  const { activeOrganization, activeMember } = useActiveOrganization();
  const { open, last } = useOpenChannel();
  if (!activeOrganization || open === undefined) {
    return (
      <ChannelsFrame>
        <RowsSkeleton />
      </ChannelsFrame>
    );
  }
  return (
    <Channels
      organizationId={activeOrganization.id}
      organizationSlug={activeOrganization.slug}
      roleKnown={!!activeMember}
      canManage={canManageChannels(activeMember?.role)}
      isMailboxOn={isMailboxOn}
      open={open}
      last={last}
    />
  );
}

function Channels({
  organizationId,
  organizationSlug,
  roleKnown,
  canManage,
  isMailboxOn,
  open,
  last,
}: {
  organizationId: string;
  organizationSlug: string;
  roleKnown: boolean;
  canManage: boolean;
  isMailboxOn: boolean;
  open: ChannelKey | null;
  last: ChannelKey | null;
}) {
  const {
    agents,
    nameOf,
    isPending: agentsPending,
  } = useAgents(organizationId);
  // Beta (#849): WhatsApp shows as "coming soon" until its flag is on.
  const isWhatsAppOn = isFlagEnabled(Flag.WHATSAPP_CONNECT);
  const shared = {
    organizationId,
    roleKnown,
    canManage,
    agents,
    agentsReady: !agentsPending,
    nameOf,
  };

  switch (open) {
    case null:
      return canManage ? (
        <ChannelDirectory
          organizationId={organizationId}
          agents={agents}
          agentsPending={agentsPending}
          nameOf={nameOf}
          isWhatsAppOn={isWhatsAppOn}
          isMailboxOn={isMailboxOn}
          focus={last}
        />
      ) : (
        // The page sends members away; this holds while the role loads.
        <ChannelsFrame>
          <RowsSkeleton />
        </ChannelsFrame>
      );
    case "website":
      return (
        <WebsitePage
          organizationId={organizationId}
          organizationSlug={organizationSlug}
          agents={agents}
          agentsReady={!agentsPending}
        />
      );
    case "whatsapp":
      return (
        <WhatsAppPage
          {...shared}
          organizationSlug={organizationSlug}
          isWhatsAppOn={isWhatsAppOn}
        />
      );
    case "email":
      return (
        <EmailInboxesCard
          {...shared}
          publicUrl={appConfig.url}
          isMailboxOn={isMailboxOn}
        />
      );
    case "telegram":
      return <TelegramBotsCard {...shared} publicUrl={appConfig.url} />;
    case "voice":
      return <VoiceNumbersCard {...shared} />;
    case "metaPages":
      return <MetaPagesCard {...shared} />;
    case "chatwoot":
      return <ChatwootBotsCard {...shared} publicUrl={appConfig.url} />;
    case "helpdesk":
      return (
        <HelpdeskCard
          organizationId={organizationId}
          publicUrl={appConfig.url}
          roleKnown={roleKnown}
          canManage={canManage}
        />
      );
  }
}
