import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";

import type { T } from "~/modules/overview/components/overview-parts";

export type AnalyticsTab = "overview" | "team";

/** The line under the tabs. On a phone it runs from edge to edge. */
export const TABS_ROW =
  "flex gap-6 border-b max-md:-mx-4 max-md:px-4 sm:max-md:-mx-6 sm:max-md:px-6";

/**
 * The Analytics pages (issue #519): the workspace overview and team
 * performance, as links under the page title (one URL each).
 */
export function AnalyticsTabs({
  t,
  slug,
  current,
}: {
  t: T;
  slug: string;
  current: AnalyticsTab;
}) {
  const paths = pathsConfig.dashboard.organization(slug);
  const tabs = [
    {
      id: "overview",
      label: t("analytics.tabs.overview"),
      href: paths.analytics,
    },
    { id: "team", label: t("analytics.tabs.team"), href: paths.analyticsTeam },
  ] as const;
  return (
    <nav aria-label={t("analytics.tabs.label")} className={TABS_ROW}>
      {tabs.map((tab) => (
        <TurboLink
          key={tab.id}
          href={tab.href}
          aria-current={tab.id === current ? "page" : undefined}
          data-testid={`analytics-tab-${tab.id}`}
          className="text-muted-foreground hover:text-foreground aria-[current]:text-foreground aria-[current]:border-primary focus-visible:outline-ring -mb-px flex h-10 items-center border-b-2 border-transparent text-sm font-medium whitespace-nowrap transition-colors duration-150 outline-none focus-visible:rounded-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid max-md:h-11"
        >
          {tab.label}
        </TurboLink>
      ))}
    </nav>
  );
}
