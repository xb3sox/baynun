"use client";

import { useQuery } from "@tanstack/react-query";
import { notFound, usePathname } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { useMediaQuery } from "@workspace/ui-web";
import { Button } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";
import { Sheet, SheetContent, SheetTitle } from "@workspace/ui-web/sheet";

import { RecordsApiError } from "~/modules/common/records/errors";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { AgentWorkspaceContext } from "../hooks/use-agent-workspace";
import { agents } from "../lib/api";
import { agentTabOf } from "../lib/playground";
import { TEST_DOCK, testDockCookieString } from "../lib/test-dock";
import { AgentNav } from "./agent-nav";
import { ChatSkeleton } from "./agent-page-skeleton";
import { AgentTestDock } from "./agent-test-dock";

import type { AgentWorkspaceState } from "../hooks/use-agent-workspace";
import type { AgentTab } from "../lib/playground";
import type { KeyboardEvent, ReactNode } from "react";

/**
 * The frame around every page of one agent: its header and tabs, and the
 * test chat that can stay open beside the page. Lives in the layout, so both
 * stay in place while the page changes.
 */
export function AgentWorkspace({
  agentId,
  defaultTestOpen,
  testCookieName,
  children,
}: {
  agentId: string;
  /** The remembered choice, or null: then the page decides. */
  defaultTestOpen: boolean | null;
  testCookieName: string;
  children: ReactNode;
}) {
  const { t } = useTranslation("dashboard");
  const tab = agentTabOf(usePathname(), agentId);
  const { activeOrganization } = useActiveOrganization();
  const query = useQuery(
    agents.queries.detail(activeOrganization?.id ?? "", agentId),
  );
  const canPublish = usePermission({ agent: ["publish"] }).allowed;
  const test = useTestPanel(tab, defaultTestOpen, testCookieName);

  const detail = query.data;
  const { openTest } = test;
  const workspace = useMemo((): AgentWorkspaceState => {
    const liveVersion = detail?.publishedVersionNumber ?? null;
    // A copy of what is live, such as after "Restore live", changes nothing.
    const isSame = liveVersion !== null && detail?.changedFields.length === 0;
    const newestVersion = isSame
      ? liveVersion
      : (detail?.latestVersion?.versionNumber ?? null);
    const hasNewer = newestVersion !== null && newestVersion !== liveVersion;
    return {
      detail,
      liveVersion,
      newestVersion,
      hasDraft: hasNewer && liveVersion !== null,
      publishWaiting: canPublish && hasNewer,
      openTest,
    };
  }, [detail, canPublish, openTest]);

  if (!detail && query.isError) {
    const status =
      query.error instanceof RecordsApiError ? query.error.status : undefined;
    if (status === 404) notFound();
    // Asking again does not give anyone access.
    const isForbidden = status === 403;
    return (
      <EmptyState
        role="alert"
        className="w-full"
        icon={<Icons.TriangleAlert />}
        title={t("agents.shell.loadError")}
        description={
          isForbidden ? t("agents.create.errors.forbidden") : t("loadError.fix")
        }
      >
        {!isForbidden && (
          <Button
            variant="outline"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {t("agents.retry")}
          </Button>
        )}
      </EmptyState>
    );
  }

  const chat = (
    <AgentTestDock
      agentId={agentId}
      composerRef={test.composerRef}
      onClose={test.close}
      className="h-full"
    />
  );

  return (
    <AgentWorkspaceContext value={workspace}>
      <div
        className={cn(
          "flex w-full min-w-0 flex-col gap-4",
          // The test page fits the window: only its messages scroll. The
          // window less the bar above, the page's padding and, from `md`,
          // the frame's own margin.
          tab === "test" &&
            "h-[calc(100svh-var(--shell-top,0px)-2rem)] min-h-144 sm:h-[calc(100svh-var(--shell-top,0px)-3rem)] md:h-[calc(100svh-var(--shell-top,0px)-4rem)] lg:h-[calc(100svh-var(--shell-top,0px)-5rem)]",
        )}
      >
        <AgentNav
          agentId={agentId}
          tab={tab}
          testButtonRef={test.buttonRef}
          phoneTestButtonRef={test.phoneButtonRef}
          test={
            test.isOffered
              ? {
                  isOpen: test.isSheetOpen,
                  isBeside: test.isDockKept,
                  onOpen: test.openTest,
                }
              : undefined
          }
        />
        <div className="flex min-h-0 w-full min-w-0 flex-1 gap-8 md:pt-2">
          <div className="min-w-0 flex-1">{children}</div>
          {test.isDockKept && (
            <section
              aria-label={t("agents.review.testChat")}
              className="hidden w-92 shrink-0 xl:block"
              onKeyDown={test.onDockKeyDown}
            >
              {/* Short enough to show its message box under the header,
                  before anything is scrolled. */}
              <div className="sticky top-[calc(var(--shell-top,0px)+1.5rem)] h-[calc(100svh-var(--shell-top,0px)-15rem)] max-h-184 min-h-96 overflow-hidden rounded-xl border">
                {detail && test.isDocked ? chat : <ChatSkeleton />}
              </div>
            </section>
          )}
        </div>
      </div>

      <Sheet
        open={test.isSheetOpen}
        onOpenChange={(open) => {
          if (!open) test.close();
        }}
      >
        <SheetContent
          size="sm"
          showCloseButton={false}
          // A keyboard goes to the message box; a finger would only call up
          // the phone's own keyboard.
          initialFocus={(openType) =>
            openType === "touch" ? true : test.composerRef.current
          }
          // Back to the button that is on screen: a phone has its own.
          finalFocus={() =>
            test.phoneButtonRef.current?.offsetParent
              ? test.phoneButtonRef.current
              : test.buttonRef.current
          }
        >
          <SheetTitle className="sr-only">
            {t("agents.review.testChat")}
          </SheetTitle>
          {detail && chat}
        </SheetContent>
      </Sheet>
    </AgentWorkspaceContext>
  );
}

/** Where the test chat opens on this page, whether it is open, and focus. */
function useTestPanel(
  tab: AgentTab,
  defaultOpen: boolean | null,
  cookieName: string,
) {
  const place = TEST_DOCK[tab];
  const isWide = useMediaQuery("(min-width: 80rem)");
  const [choice, setChoice] = useState(defaultOpen);
  // Open for one page only: it covers the page, so it never follows along.
  const [sheetTab, setSheetTab] = useState<AgentTab | null>(null);
  // Where the focus goes once a panel opened or closed by hand has moved.
  const nextFocus = useRef<"chat" | "button" | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const phoneButtonRef = useRef<HTMLButtonElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  const isOffered = place !== "none";
  const opensInSheet = place === "sheet" || !isWide;
  // The server cannot measure the window: it keeps the place, CSS hides it.
  const isDockKept =
    isOffered && place !== "sheet" && (choice ?? place === "open");
  const isDocked = isDockKept && isWide;
  const isSheetOpen = isOffered && opensInSheet && sheetTab === tab;

  // Only a panel opened by hand takes the focus. It comes back to the button
  // after the panel is gone: the button is hidden until then.
  useEffect(() => {
    const next = nextFocus.current;
    nextFocus.current = null;
    if (next === "chat" && isDocked) composerRef.current?.focus();
    if (next === "button" && !isDocked) buttonRef.current?.focus();
  }, [isDocked]);

  const actions = useMemo(() => {
    const remember = (isOpen: boolean) => {
      setChoice(isOpen);
      document.cookie = testDockCookieString(cookieName, isOpen);
    };
    return {
      openTest: () => {
        if (!isOffered) return;
        if (opensInSheet) {
          setSheetTab(tab);
          return;
        }
        if (isDocked) {
          composerRef.current?.focus();
          return;
        }
        nextFocus.current = "chat";
        remember(true);
      },
      close: () => {
        if (opensInSheet) {
          setSheetTab(null);
          return;
        }
        nextFocus.current = "button";
        remember(false);
      },
    };
  }, [cookieName, isDocked, isOffered, opensInSheet, tab]);

  return {
    ...actions,
    onDockKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      const panel = event.currentTarget;
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        // Not from a sheet or a passage that is open on top of it.
        !(event.target instanceof Node && panel.contains(event.target)) ||
        panel.querySelector("[aria-expanded=true]")
      )
        return;
      actions.close();
    },
    isOffered,
    isDockKept,
    isDocked,
    isSheetOpen,
    buttonRef,
    phoneButtonRef,
    composerRef,
  };
}
