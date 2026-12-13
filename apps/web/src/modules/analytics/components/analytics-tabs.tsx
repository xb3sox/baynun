import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";

import type { T } from "~/modules/overview/components/overview-parts";

type AnalyticsTab = "overview" | "team";

/**
 * The Analytics sections (issue #519): the workspace overview and team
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
    <nav aria-label={t("analytics.tabs.label")} className="overflow-x-auto">
      {/* The line tabs' look; `tabsListVariants` is client-only. */}
      <div className="flex min-w-full items-center gap-1 border-b px-1 pt-1">
        {tabs.map((tab) => (
          <TurboLink
            key={tab.id}
            href={tab.href}
            aria-current={tab.id === current ? "page" : undefined}
            data-testid={`analytics-tab-${tab.id}`}
            className="text-muted-foreground hover:text-foreground aria-[current=page]:text-primary aria-[current=page]:border-primary focus-visible:outline-ring inline-flex min-h-10 items-center border-b-2 border-transparent px-3 text-sm font-medium focus-visible:outline-2 focus-visible:-outline-offset-3 focus-visible:outline-solid"
          >
            {tab.label}
          </TurboLink>
        ))}
      </div>
    </nav>
  );
}
