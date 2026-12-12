import { redirect } from "next/navigation";
import { Suspense } from "react";

import { hasAdminPermission } from "@workspace/auth";
import { Icons } from "@workspace/ui-web/icons";
import { SidebarInset, SidebarProvider } from "@workspace/ui-web/sidebar";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { getSession } from "~/lib/auth/server";
import { getLocale } from "~/lib/i18n";
import { noindexMetadata } from "~/lib/metadata";
import { AppSegmentProviders } from "~/lib/providers/app-segment";
import { getSidebarDefaultOpen } from "~/lib/sidebar";
import { getLatestChangelogAt } from "~/modules/changelog/entries";
import { DashboardActionBar } from "~/modules/common/layout/dashboard/action-bar";
import { DashboardInset } from "~/modules/common/layout/dashboard/inset";
import { DashboardSidebar } from "~/modules/common/layout/dashboard/sidebar/index";
import { DashboardSidebarSkeleton } from "~/modules/common/layout/dashboard/sidebar/skeleton";
import { SkipLink } from "~/modules/common/skip-link";

const menu = [
  {
    label: "admin",
    items: [
      {
        title: "home",
        href: pathsConfig.admin.index,
        icon: <Icons.Home />,
      },
      {
        title: "users",
        href: pathsConfig.admin.users.index,
        exact: false,
        icon: <Icons.UsersRound />,
      },
      {
        title: "organizations",
        href: pathsConfig.admin.organizations.index,
        exact: false,
        icon: <Icons.Building />,
      },
      {
        title: "customers",
        href: pathsConfig.admin.customers.index,
        exact: false,
        icon: <Icons.HandCoins />,
      },
      {
        title: "margins",
        href: pathsConfig.admin.margins.index,
        exact: false,
        icon: <Icons.TrendingUp />,
      },
      {
        title: "waitlist",
        href: pathsConfig.admin.waitlist.index,
        exact: false,
        icon: <Icons.Mail />,
      },
      {
        title: "demoAgents",
        href: pathsConfig.admin.demo.index,
        exact: false,
        icon: <Icons.Bot />,
      },
      {
        title: "health",
        href: pathsConfig.admin.health.index,
        exact: false,
        icon: <Icons.Stethoscope />,
      },
      {
        title: "cancellations",
        href: pathsConfig.admin.cancellations.index,
        exact: false,
        icon: <Icons.CircleX />,
      },
      {
        title: "challenge",
        href: pathsConfig.admin.challenge.index,
        exact: false,
        icon: <Icons.MessagesSquare />,
      },
    ],
  },
];

/** Private area: never indexed (also disallowed in robots.txt). */
export const metadata = noindexMetadata;

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const defaultOpen = await getSidebarDefaultOpen();

  return (
    <AppSegmentProviders>
      <SidebarProvider defaultOpen={defaultOpen}>
        <SkipLink />
        <Suspense fallback={<WorkspaceSkeleton />}>
          <AdminWorkspace>{children}</AdminWorkspace>
        </Suspense>
      </SidebarProvider>
    </AppSegmentProviders>
  );
}

function WorkspaceSkeleton() {
  return (
    <>
      <DashboardSidebarSkeleton />
      <SidebarInset id="main" tabIndex={-1} className="outline-none">
        <div className="h-14 border-b" />
        <DashboardInset>
          <Skeleton className="h-96 w-full" />
        </DashboardInset>
      </SidebarInset>
    </>
  );
}

/**
 * The sidebar and the page stream as one Suspense boundary so they hydrate
 * together; as separate boundaries the page could hydrate and navigate
 * before the sidebar, which then no longer matched the server HTML.
 */
async function AdminWorkspace({ children }: { children: React.ReactNode }) {
  const session = await getSession();

  if (!session?.user) {
    return redirect(pathsConfig.auth.login);
  }

  const { user } = session;

  if (!hasAdminPermission(user)) {
    return redirect(pathsConfig.dashboard.user.index);
  }

  return (
    <>
      <DashboardSidebar menu={menu} />
      <SidebarInset id="main" tabIndex={-1} className="outline-none">
        <DashboardActionBar
          menu={menu}
          user={user}
          switcher={false}
          latestChangelogAt={getLatestChangelogAt(await getLocale())}
        />
        <DashboardInset>{children}</DashboardInset>
      </SidebarInset>
    </>
  );
}
