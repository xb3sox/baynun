"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { canManageInbox } from "../lib/labels";
import { contactPanelCookieString } from "../lib/panel-state";
import { PresenceProvider } from "../lib/use-presence";
import { ContactPanel, ContactSheet } from "./contact-panel";
import { ConversationList } from "./conversation-list";
import { Notice } from "./notice";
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
 * screen: the dashboard's top bar steps aside (`data-inbox-thread`).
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

  if (!activeOrganization) {
    return <Skeleton className="h-[32rem] w-full" />;
  }

  const paths = pathsConfig.dashboard.organization(activeOrganization.slug);
  const canManage = canManageInbox(activeMember?.role);

  return (
    <div
      data-inbox-root
      data-inbox-thread={selectedId ? "" : undefined}
      className="bg-background relative flex h-[calc(100dvh-3.5rem-var(--banner-height,0px))] min-h-80 w-full overflow-hidden [--below-offline:max(var(--offline-height,0px)-var(--banner-height,0px),0px)] data-inbox-thread:max-md:mt-(--below-offline) data-inbox-thread:max-md:h-[calc(100dvh-var(--banner-height,0px)-var(--below-offline))] md:h-[calc(100dvh-4.5rem-var(--banner-height,0px))] md:rounded-b-xl"
    >
      <aside
        aria-label={t("inbox.listLabel")}
        className={cn(
          "min-w-0 flex-col lg:flex lg:w-80 lg:shrink-0 lg:border-e xl:w-86",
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
                    canManage={canManage}
                  />
                ) : null
              }
            />
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center">
            <Notice
              title={t("inbox.selectTitle")}
              description={t("inbox.selectDescription")}
            />
          </div>
        )}
      </section>
      {selectedId ? (
        <ContactSheet
          organizationId={activeOrganization.id}
          conversationId={selectedId}
          canManage={canManage}
          open={sheetOpen}
          onOpenChange={setSheetOpen}
        />
      ) : null}
      <ShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />
    </div>
  );
}
