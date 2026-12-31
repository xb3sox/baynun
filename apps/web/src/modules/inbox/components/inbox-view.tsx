"use client";

import { useQuery } from "@tanstack/react-query";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { PermissionDenied } from "@workspace/ui-web/permission-denied";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { SegmentLoading } from "~/modules/common/states/segment-loading";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { inbox, InboxApiError } from "../lib/api";
import { canManageInbox } from "../lib/labels";
import { contactPanelCookieString } from "../lib/panel-state";
import { PresenceProvider } from "../lib/use-presence";
import { ContactPanel, ContactSheet } from "./contact-panel";
import { ConversationList } from "./conversation-list";
import { InboxIdle } from "./inbox-idle";
import {
  AnnouncerProvider,
  ShortcutsDialog,
  useAnnounce,
  useInboxShortcuts,
} from "./shortcuts";
import { Thread } from "./thread";

/**
 * Two-pane inbox: conversation list on the inline-start side, the selected
 * thread beside it, and from 1440 px the record column on the inline-end side,
 * under the thread's header. The selected conversation is the `[conversationId]` route segment, so
 * it is deep-linkable and back/forward move between threads. Below `lg` only
 * one pane shows at a time (list, or thread with a back control), and the
 * contact details open in a sheet. A phone gives an open thread the whole
 * screen, and the dashboard's top bar steps aside (`data-inbox-thread`).
 */
export function InboxView({
  defaultPanelOpen,
  panelCookieName,
}: {
  /** From the user's cookie on the server, so the first paint already agrees. */
  defaultPanelOpen: boolean;
  panelCookieName: string;
}) {
  return (
    <AnnouncerProvider>
      <WorkspacePresence>
        <InboxShell
          defaultPanelOpen={defaultPanelOpen}
          panelCookieName={panelCookieName}
        />
      </WorkspacePresence>
    </AnnouncerProvider>
  );
}

/** Who else is where in the active workspace's inbox, live (issue #517). */
function WorkspacePresence({ children }: { children: React.ReactNode }) {
  const { activeOrganization } = useActiveOrganization();
  const session = authClient.useSession();
  if (!activeOrganization) return children;
  return (
    <PresenceProvider
      organizationId={activeOrganization.id}
      currentUserId={session.data?.user.id}
    >
      {children}
    </PresenceProvider>
  );
}

const WIDE_PANEL = "(min-width: 90rem)";

function InboxShell({
  defaultPanelOpen,
  panelCookieName,
}: {
  defaultPanelOpen: boolean;
  panelCookieName: string;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const params = useParams<{ conversationId?: string }>();
  const router = useRouter();
  const announce = useAnnounce();
  const selectedId = params.conversationId;
  const { activeOrganization, activeMember } = useActiveOrganization();
  const session = authClient.useSession();
  const [panelOpen, setPanelOpen] = useState(defaultPanelOpen);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  // The sheet is for narrower screens; close it when the window grows wide.
  useEffect(() => {
    const query = window.matchMedia(WIDE_PANEL);
    const onChange = (event: MediaQueryListEvent) => {
      if (event.matches) setSheetOpen(false);
    };
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  const togglePanel = () => {
    const next = !panelOpen;
    setPanelOpen(next);
    document.cookie = contactPanelCookieString(panelCookieName, next);
  };

  // j / k walk the conversations the list shows, in its order.
  const move = (step: 1 | -1) => {
    const links = Array.from(
      document.querySelectorAll<HTMLAnchorElement>("a[data-conversation-id]"),
    );
    const index = links.findIndex(
      (link) => link.dataset.conversationId === selectedId,
    );
    const next =
      index === -1
        ? step === 1
          ? links[0]
          : links.at(-1)
        : links[index + step];
    if (!next) {
      announce(t("inbox.shortcuts.announceNoMore"));
      return;
    }
    next.scrollIntoView({ block: "nearest" });
    // Keep keyboard focus in the list when it is on screen.
    if (next.offsetParent !== null) next.focus({ preventScroll: true });
    router.push(next.getAttribute("href") ?? "");
    announce(
      t("inbox.shortcuts.announceMoved", {
        position: links.indexOf(next) + 1,
        total: links.length,
        name: next.dataset.conversationName ?? "",
      }),
    );
  };
  useInboxShortcuts({
    next: () => move(1),
    previous: () => move(-1),
    help: () => setHelpOpen(true),
  });

  const organizationId = activeOrganization?.id;
  const { error } = useQuery({
    ...inbox.queries.counts(organizationId ?? ""),
    enabled: organizationId !== undefined,
  });

  if (!activeOrganization) return <SegmentLoading shape="inbox" />;
  if (error instanceof InboxApiError && error.status === 403) {
    return (
      <PermissionDenied
        title={t("inbox.noAccessTitle")}
        description={t("inbox.noAccessDescription")}
        className="py-24"
      />
    );
  }

  const paths = pathsConfig.dashboard.organization(activeOrganization.slug);
  const canManage = canManageInbox(activeMember?.role);

  return (
    // Contained: a long link in a message must not push the page frame wider.
    <div
      data-inbox-root
      data-inbox-thread={selectedId ? "" : undefined}
      className="bg-background relative flex h-[calc(100dvh-var(--shell-top,0px))] min-h-80 w-full overflow-hidden contain-inline-size data-inbox-thread:max-md:h-[calc(100dvh-var(--shell-banners,0px))] md:h-[calc(100dvh-1rem-var(--shell-top,0px))] md:rounded-b-xl"
    >
      <aside
        aria-label={t("inbox.listLabel")}
        className={cn(
          "min-w-0 flex-col lg:flex lg:w-80 lg:shrink-0 lg:border-e min-[90rem]:w-86",
          selectedId ? "hidden" : "flex w-full",
        )}
      >
        <ConversationList
          organizationId={activeOrganization.id}
          organizationSlug={activeOrganization.slug}
          selectedId={selectedId}
          currentUserId={session.data?.user.id}
          canManage={canManage}
          onOpenHelp={() => setHelpOpen(true)}
        />
      </aside>
      <section
        className={cn(
          "min-w-0 flex-1 flex-col lg:flex",
          selectedId ? "flex" : "hidden",
        )}
      >
        {selectedId ? (
          <>
            {/* Below lg the list pane (and its h1) is hidden while a
                conversation is open: keep one h1 on the page (#271). */}
            <h1 className="sr-only lg:hidden">{t("common:inbox")}</h1>
            <Thread
              key={selectedId}
              organizationId={activeOrganization.id}
              conversationId={selectedId}
              currentUserId={session.data?.user.id}
              backHref={paths.inbox.index}
              canManage={canManage}
              panelOpen={panelOpen}
              onTogglePanel={togglePanel}
              onOpenSheet={() => setSheetOpen(true)}
              panel={
                panelOpen ? (
                  <ContactPanel
                    organizationId={activeOrganization.id}
                    conversationId={selectedId}
                    currentUserId={session.data?.user.id}
                    canManage={canManage}
                  />
                ) : null
              }
            />
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center">
            <InboxIdle
              organizationId={activeOrganization.id}
              hrefOf={paths.inbox.conversation}
              agentsHref={paths.agents.index}
            />
          </div>
        )}
      </section>
      {selectedId ? (
        <ContactSheet
          organizationId={activeOrganization.id}
          conversationId={selectedId}
          currentUserId={session.data?.user.id}
          canManage={canManage}
          open={sheetOpen}
          onOpenChange={setSheetOpen}
        />
      ) : null}
      <ShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />
    </div>
  );
}
