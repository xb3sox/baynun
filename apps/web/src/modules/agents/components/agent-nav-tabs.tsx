"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useId, useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { useDeployTab } from "../hooks/use-deploy-tab";
import { DEPLOY_TABS } from "../lib/deploy";
import { openInquiriesQuery } from "../lib/inquiries";
import { MAIN_ROW, SECOND_ROW } from "./agent-nav-skeleton";

import type { AgentTab } from "../lib/playground";

/** The API lists at most this many open questions. */
const INQUIRIES_LIMIT = 100;

interface AgentPage {
  readonly id: string;
  readonly label: string;
  readonly href: string;
  /** How many things wait there. */
  readonly count?: string;
  /** Opens it in place, where the page that holds it is open already. */
  readonly onNavigate?: React.ComponentProps<typeof Link>["onNavigate"];
}

interface PageGroup {
  readonly label: string;
  /** The first one is where the main tab leads. */
  readonly pages: readonly [AgentPage, ...AgentPage[]];
}

/**
 * The two levels of an agent's pages. Both rows are children of the workspace
 * itself (`contents`), so on a phone the main tabs can stay in place while
 * everything above and below them scrolls away.
 */
export function AgentTabs({
  agentId,
  tab,
  testButton,
}: {
  agentId: string;
  tab: AgentTab;
  /** Opens the test chat. On a phone it stands beside the page picker. */
  testButton?: React.ReactNode;
}) {
  const { t } = useTranslation("dashboard");
  const { groups, pickerGroups, currentGroup, currentPage } = useAgentPages(
    agentId,
    tab,
  );
  const hasPages = !!currentGroup && currentGroup.pages.length > 1;

  return (
    <nav aria-label={t("agents.navLabel")} className="contents">
      <div className={cn(MAIN_ROW, "z-10 sm:gap-6")}>
        {groups.map((group) => (
          <Link
            key={group.label}
            href={group.pages[0].href}
            onNavigate={group.pages[0].onNavigate}
            aria-current={group === currentGroup ? "location" : undefined}
            className="text-muted-foreground hover:text-foreground aria-[current]:text-foreground aria-[current]:border-primary focus-visible:outline-ring -mb-px flex h-10 items-center justify-center border-b-2 border-transparent text-sm font-medium whitespace-nowrap transition-colors duration-150 outline-none focus-visible:rounded-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid max-md:h-11 max-sm:flex-auto max-sm:px-1.5"
          >
            {group.label}
          </Link>
        ))}
      </div>
      {/* A group of one page has no second row: its name is on the tab. */}
      <div
        className={cn(
          SECOND_ROW,
          !hasPages && (currentGroup && !testButton ? "hidden" : "md:hidden"),
        )}
      >
        <div className="flex gap-5 max-md:hidden">
          {currentGroup?.pages.map((page) => (
            <Link
              key={page.id}
              href={page.href}
              onNavigate={page.onNavigate}
              aria-current={page.id === currentPage ? "page" : undefined}
              className="text-muted-foreground hover:text-foreground aria-[current]:text-foreground focus-visible:outline-ring flex h-6 items-center gap-1.5 rounded-sm text-sm whitespace-nowrap transition-colors duration-150 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid aria-[current]:font-medium"
            >
              {page.label}
              <PageCount count={page.count} />
            </Link>
          ))}
        </div>
        {hasPages || !currentGroup ? (
          <PagePicker groups={pickerGroups} currentPage={currentPage} />
        ) : null}
        {testButton}
      </div>
    </nav>
  );
}

/** Every page of the agent by group, and the one that is open. */
function useAgentPages(agentId: string, tab: AgentTab) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const routes = pathsConfig.dashboard.organization(
    activeOrganization?.slug ?? "",
  ).agents;
  const questions = useQuery({
    ...openInquiriesQuery(activeOrganization?.id ?? "", agentId),
    // Only the pages that show the number ask for it.
    enabled: !!activeOrganization && tab === "knowledge",
  });
  const open = questions.data?.inquiries.length ?? 0;
  const [deployTab, openDeployTab] = useDeployTab();
  const pathname = usePathname();
  const isQueue = pathname.endsWith(routes.unanswered(agentId));

  // One page with three parts: a switch keeps what was typed in each.
  const deployPage = (id: (typeof DEPLOY_TABS)[number]): AgentPage => ({
    id,
    label: t(`agents.deploy.tabs.${id}`),
    // On the page itself, its own address: the question about unsaved changes
    // is only for links that lead away from it.
    href: `${tab === "deploy" ? pathname : routes.deploy(agentId)}${id === DEPLOY_TABS[0] ? "" : `?tab=${id}`}`,
    onNavigate:
      tab === "deploy"
        ? (event) => {
            event.preventDefault();
            void openDeployTab(id);
          }
        : undefined,
  });

  const groups: readonly PageGroup[] = [
    {
      label: t("agents.tabs.test"),
      pages: [
        {
          id: "test",
          label: t("agents.review.testChat"),
          href: routes.detail(agentId),
        },
        {
          id: "evals",
          label: t("agents.tabs.evals"),
          href: routes.evals(agentId),
        },
      ],
    },
    {
      label: t("agents.knowledge"),
      pages: [
        {
          id: "knowledge",
          label: t("agents.citationsHeading"),
          href: routes.knowledge(agentId),
        },
        {
          id: "unanswered",
          label: t("agents.unanswered.title"),
          href: routes.unanswered(agentId),
          count:
            open >= INQUIRIES_LIMIT
              ? `${INQUIRIES_LIMIT}+`
              : open > 0
                ? String(open)
                : undefined,
        },
      ],
    },
    {
      label: t("agents.review.configure"),
      pages: [
        {
          id: "behaviour",
          label: t("agents.tabs.behaviour"),
          href: routes.behaviour(agentId),
        },
        {
          id: "flows",
          label: t("agents.tabs.flows"),
          href: routes.flows(agentId),
        },
        {
          id: "actions",
          label: t("agents.actions.nav"),
          href: routes.actions(agentId),
        },
        {
          id: "settings",
          label: t("agents.tabs.settings"),
          href: routes.settings(agentId),
        },
      ],
    },
    {
      label: t("agents.deploy.nav"),
      pages: [
        deployPage("install"),
        deployPage("appearance"),
        deployPage("access"),
      ],
    },
  ];
  const currentPage =
    tab === "deploy"
      ? deployTab
      : tab === "knowledge" && isQueue
        ? "unanswered"
        : tab;
  // Version history belongs to no tab: it opens from the header.
  const currentGroup = groups.find((group) =>
    group.pages.some((page) => page.id === currentPage),
  );
  const history: PageGroup = {
    label: t("agents.review.history"),
    pages: [
      {
        id: "releases",
        label: t("agents.review.history"),
        href: routes.releases(agentId),
      },
    ],
  };
  return {
    groups,
    pickerGroups: [...groups, history],
    currentGroup,
    currentPage,
  };
}

function PageCount({ count }: { count: string | undefined }) {
  if (!count) return null;
  return (
    <bdi dir="ltr" className="text-muted-foreground font-normal tabular-nums">
      {count}
    </bdi>
  );
}

/**
 * The second level on a phone: the open page's name, over the phone's own
 * list of every page the agent has, so each one is two taps away.
 */
function PagePicker({
  groups,
  currentPage,
}: {
  groups: readonly PageGroup[];
  currentPage: string;
}) {
  const { t } = useTranslation("dashboard");
  const linksRef = useRef<HTMLDivElement>(null);
  const selectId = useId();
  const hintId = useId();
  const pages = groups.flatMap((group) => group.pages);
  const current = pages.find((page) => page.id === currentPage);

  return (
    <div className="after:outline-ring relative flex h-11 min-w-0 items-center gap-1.5 text-sm font-medium after:pointer-events-none after:absolute after:-inset-x-1.5 after:inset-y-1.5 after:rounded-md has-focus-visible:after:outline-2 has-focus-visible:after:outline-solid md:hidden">
      <label htmlFor={selectId} className="sr-only">
        {t("agents.navLabel")}
      </label>
      <span aria-hidden className="flex min-w-0 items-center gap-1.5">
        <span className="truncate">{current?.label}</span>
        <PageCount count={current?.count} />
        <Icons.ChevronDown className="text-muted-foreground size-4 shrink-0" />
      </span>
      <p id={hintId} className="sr-only">
        {t("agents.shell.pickerHint")}
      </p>
      <select
        id={selectId}
        aria-describedby={hintId}
        value={currentPage}
        // Follows the page's own link, so a page with unsaved changes asks
        // first, as it does for every other link.
        onChange={(event) => {
          const links = linksRef.current?.querySelectorAll("a");
          links?.item(event.target.selectedIndex)?.click();
        }}
        // Lies unseen over the name, so a tap opens the phone's own list.
        className="absolute inset-0 size-full cursor-pointer appearance-none text-base opacity-0"
      >
        {groups.map((group) =>
          group.pages.length > 1 ? (
            <optgroup key={group.label} label={group.label}>
              {group.pages.map((page) => (
                <PageOption key={page.id} page={page} />
              ))}
            </optgroup>
          ) : (
            <PageOption key={group.label} page={group.pages[0]} />
          ),
        )}
      </select>
      <div ref={linksRef} hidden>
        {pages.map((page) => (
          <Link
            key={page.id}
            href={page.href}
            onNavigate={page.onNavigate}
            prefetch={false}
            tabIndex={-1}
          >
            {page.label}
          </Link>
        ))}
      </div>
    </div>
  );
}

function PageOption({ page }: { page: AgentPage }) {
  return (
    <option value={page.id}>
      {page.count ? `${page.label} (${page.count})` : page.label}
    </option>
  );
}
