"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { pathsConfig } from "~/config/paths";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { PersonAvatar } from "~/modules/common/records/person-avatar";
import { RowMenu } from "~/modules/common/records/row-menu";
import { TurboLink } from "~/modules/common/turbo-link";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { useAgentWorkspace } from "../hooks/use-agent-workspace";
import { openInquiriesQuery } from "../lib/inquiries";
import { agentTabOf } from "../lib/playground";
import { AgentPublishDialog } from "./agent-publish-dialog";
import { AgentStatus } from "./agent-status";

import type { AgentTab } from "../lib/playground";
import type { Ref } from "react";

/** The API lists at most this many open questions. */
const INQUIRIES_LIMIT = 100;

/** The button that opens the test chat beside the page. */
interface TestToggle {
  /** The chat is open over the page. */
  readonly isOpen: boolean;
  /**
   * The chat stands beside the page on wide screens. It has its own title and
   * close button there, so this button steps aside.
   */
  readonly isBeside: boolean;
  readonly onOpen: () => void;
}

/**
 * The agent's header: which agent, what customers get, what waits, and the
 * way to every page about it. Lives in the layout, once for all of them.
 */
export function AgentNav({
  agentId,
  tab,
  test,
  testButtonRef,
}: {
  agentId: string;
  tab: AgentTab;
  /** Left out on pages that are a chat or run their own tests. */
  test?: TestToggle;
  testButtonRef?: Ref<HTMLButtonElement>;
}) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const routes = pathsConfig.dashboard.organization(
    activeOrganization?.slug ?? "",
  ).agents;
  const { detail, liveVersion, newestVersion, hasDraft, publishWaiting } =
    useAgentWorkspace();
  const publishPermission = usePermission({ agent: ["publish"] });
  const [isReviewing, setIsReviewing] = useState(false);

  if (!detail) return <AgentNavSkeleton />;
  const name = detail.agent.name || t("agents.defaultName");

  return (
    <PageHeader
      className={cn(
        "relative w-full min-w-0",
        // On a phone the small buttons stand beside the name. Without a
        // Publish button there is no row of actions, and no gap for one.
        "max-sm:[&>div:first-child]:gap-0",
        test ? "max-sm:[&_h1]:pe-23" : "max-sm:[&_h1]:pe-12",
      )}
      leading={<PersonAvatar name={name} size="lg" />}
      title={
        // Starts where the page starts, whatever language the name is in. The
        // padding is room for the tail of a last letter such as "ر", which
        // the two-line limit would cut off.
        <span
          dir="auto"
          title={name}
          className="-mx-1 line-clamp-2 max-w-160 px-1 [text-align:-webkit-match-parent] [text-align:match-parent] text-wrap"
        >
          {name}
        </span>
      }
      status={
        <>
          <AgentStatus status={detail.agent.status} />
          {liveVersion === null ? (
            <span>{t("agents.review.none")}</span>
          ) : (
            <TurboLink
              href={routes.releases(agentId)}
              title={t("agents.review.history")}
              className="hover:text-foreground focus-visible:outline-ring rounded-sm underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid max-md:-my-3 max-md:py-3"
            >
              {t("agents.review.version", { number: liveVersion })}
            </TurboLink>
          )}
          {hasDraft && (
            <StatusDot tone="warning" className="text-foreground">
              {t("agents.shell.unpublished")}
            </StatusDot>
          )}
          {newestVersion !== null &&
            newestVersion !== liveVersion &&
            !publishPermission.isLoading &&
            !publishPermission.allowed && (
              <span>{t("agents.review.owner")}</span>
            )}
        </>
      }
      actions={
        <>
          {test && (
            <Button
              ref={testButtonRef}
              type="button"
              variant="outline"
              className={cn(
                "max-sm:absolute max-sm:end-11 max-sm:top-0 max-sm:size-11 max-sm:border-transparent max-sm:bg-transparent max-sm:p-0 max-sm:shadow-none",
                test.isBeside && "xl:hidden",
              )}
              aria-expanded={test.isOpen}
              onClick={test.onOpen}
            >
              <Icons.MessageCircle aria-hidden />
              <span className="max-sm:sr-only">
                {t("agents.review.testChat")}
              </span>
            </Button>
          )}
          {publishWaiting && (
            <Button
              type="button"
              className="max-sm:mt-3 max-sm:flex-1"
              onClick={() => setIsReviewing(true)}
            >
              {t("agents.review.title")}
            </Button>
          )}
          {/* On a phone it stands beside the name, not in a row of its own. */}
          <div className="max-sm:absolute max-sm:end-0 max-sm:top-0">
            <RowMenu name={name}>
              <DropdownMenuItem
                render={<TurboLink href={routes.releases(agentId)} />}
              >
                <Icons.Clock aria-hidden />
                {t("agents.review.history")}
              </DropdownMenuItem>
              {publishPermission.allowed && liveVersion !== null && (
                <DropdownMenuItem onClick={() => setIsReviewing(true)}>
                  <Icons.Info aria-hidden />
                  {t("agents.shell.liveDetails")}
                </DropdownMenuItem>
              )}
            </RowMenu>
          </div>
          {publishPermission.allowed && (
            <AgentPublishDialog
              agentId={agentId}
              isOpen={isReviewing}
              onOpenChange={setIsReviewing}
            />
          )}
        </>
      }
    >
      <AgentTabs agentId={agentId} tab={tab} />
    </PageHeader>
  );
}

interface TabGroup {
  readonly label: string;
  readonly pages: readonly AgentTab[];
}

function AgentTabs({ agentId, tab }: { agentId: string; tab: AgentTab }) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const routes = pathsConfig.dashboard.organization(
    activeOrganization?.slug ?? "",
  ).agents;

  const groups: readonly TabGroup[] = [
    { label: t("agents.tabs.test"), pages: ["test", "evals"] },
    { label: t("agents.knowledge"), pages: ["knowledge"] },
    {
      label: t("agents.review.configure"),
      pages: ["behaviour", "flows", "actions", "settings"],
    },
    { label: t("agents.deploy.nav"), pages: ["deploy"] },
  ];
  // Version history belongs to none: it opens from the header.
  const current = groups.find((group) => group.pages.includes(tab));
  const labels: Partial<Record<AgentTab, string>> = {
    test: t("agents.review.testChat"),
    evals: t("agents.tabs.evals"),
    behaviour: t("agents.tabs.behaviour"),
    flows: t("agents.tabs.flows"),
    actions: t("agents.actions.nav"),
    settings: t("agents.tabs.settings"),
  };
  const href = (page: AgentTab) =>
    page === "test" ? routes.detail(agentId) : routes[page](agentId);

  return (
    <nav aria-label={t("agents.navLabel")} className="flex min-w-0 flex-col">
      <div className="flex border-b sm:gap-6">
        {groups.map((group) => (
          <Link
            key={group.label}
            href={href(group.pages[0] ?? "test")}
            aria-current={group === current ? "location" : undefined}
            className="text-muted-foreground hover:text-foreground aria-[current]:text-foreground aria-[current]:border-primary focus-visible:outline-ring -mb-px flex h-10 items-center justify-center border-b-2 border-transparent text-sm font-medium whitespace-nowrap transition-colors duration-150 outline-none focus-visible:rounded-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid max-md:h-11 max-sm:flex-auto max-sm:px-1.5"
          >
            {group.label}
          </Link>
        ))}
      </div>
      {tab === "knowledge" ? (
        <KnowledgePages agentId={agentId} />
      ) : (
        current &&
        current.pages.length > 1 && (
          <SubTabs>
            {current.pages.map((page) => (
              <SubTab key={page} href={href(page)} isCurrent={page === tab}>
                {labels[page]}
              </SubTab>
            ))}
          </SubTabs>
        )
      )}
    </nav>
  );
}

function KnowledgePages({ agentId }: { agentId: string }) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const routes = pathsConfig.dashboard.organization(
    activeOrganization?.slug ?? "",
  ).agents;
  const questions = useQuery(
    openInquiriesQuery(activeOrganization?.id ?? "", agentId),
  );
  const open = questions.data?.inquiries.length ?? 0;
  const count = open >= INQUIRIES_LIMIT ? `${INQUIRIES_LIMIT}+` : String(open);
  const isQueue = usePathname().endsWith(routes.unanswered(agentId));

  return (
    <SubTabs>
      <SubTab href={routes.knowledge(agentId)} isCurrent={!isQueue}>
        {t("agents.citationsHeading")}
      </SubTab>
      <SubTab href={routes.unanswered(agentId)} isCurrent={isQueue}>
        {t("agents.unanswered.title")}
        {open > 0 && (
          <span className="text-muted-foreground tabular-nums">{count}</span>
        )}
      </SubTab>
    </SubTabs>
  );
}

/** Scrolls sideways in its own box on a narrow phone, never the page. */
function SubTabs({ children }: { children: React.ReactNode }) {
  return (
    <div className="-mx-1 flex [scrollbar-width:none] gap-1 overflow-x-auto px-1 pt-2">
      {children}
    </div>
  );
}

function SubTab({
  href,
  isCurrent,
  children,
}: {
  href: string;
  isCurrent: boolean;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-current={isCurrent ? "page" : undefined}
      className={cn(
        "focus-visible:outline-ring flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-sm whitespace-nowrap transition-colors duration-150 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid max-md:h-11",
        isCurrent
          ? "bg-secondary text-foreground font-medium"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </Link>
  );
}

const TAB_WIDTHS = ["w-10", "w-18", "w-18", "w-14"] as const;

/** The header's own shape, so nothing moves when the agent loads. */
export function AgentNavSkeleton() {
  const { t } = useTranslation("common");
  const { agentId } = useParams<{ agentId: string }>();
  const tab = agentTabOf(usePathname(), agentId);
  // Every group but these two has a second row of tabs.
  const hasSubTabs = tab !== "deploy" && tab !== "releases";
  return (
    <div role="status" aria-busy="true" className="flex w-full flex-col gap-4">
      <span className="sr-only">{t("loading")}</span>
      <div aria-hidden className="flex items-start gap-3">
        <Skeleton className="size-11 shrink-0 rounded-full" />
        <div className="flex h-14.5 min-w-0 flex-1 flex-col gap-2 pt-1 max-sm:h-13.5">
          <Skeleton className="h-6 w-52 max-w-full" />
          <Skeleton className="h-4 w-36" />
        </div>
      </div>
      <div aria-hidden className="flex flex-col">
        <div className="flex h-10 items-center gap-6 border-b max-md:h-11">
          {TAB_WIDTHS.map((width, index) => (
            <Skeleton key={index} className={cn("h-3", width)} />
          ))}
        </div>
        {hasSubTabs && (
          <div className="flex gap-1 pt-2">
            <Skeleton className="h-8 w-22 rounded-lg max-md:h-11" />
          </div>
        )}
      </div>
    </div>
  );
}
