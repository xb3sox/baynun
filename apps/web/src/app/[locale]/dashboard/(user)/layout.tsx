import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { getBillingSummaryResponseSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
import { Icons } from "@workspace/ui-web/icons";
import { SidebarInset, SidebarProvider } from "@workspace/ui-web/sidebar";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getSession } from "~/lib/auth/server";
import { getLocale } from "~/lib/i18n";
import { noindexMetadata } from "~/lib/metadata";
import { getQueryClient } from "~/lib/query/server";
import { getSidebarDefaultOpen } from "~/lib/sidebar";
import { billing } from "~/modules/billing/lib/api";
import { getLatestChangelogAt } from "~/modules/changelog/entries";
import { DashboardActionBar } from "~/modules/common/layout/dashboard/action-bar";
import { DashboardInset } from "~/modules/common/layout/dashboard/inset";
import { DashboardSidebar } from "~/modules/common/layout/dashboard/sidebar/index";
import { DashboardSidebarSkeleton } from "~/modules/common/layout/dashboard/sidebar/skeleton";
import { SkipLink } from "~/modules/common/skip-link";

const menu = [
  {
    label: "platform",
    items: [
      {
        title: "home",
        href: pathsConfig.dashboard.user.index,
        icon: <Icons.Home />,
      },
    ],
  },
  {
    label: "account",
    items: [
      {
        title: "settings",
        href: pathsConfig.dashboard.user.settings.index,
        icon: <Icons.Settings />,
        // Stays current (and keeps its breadcrumb) on Security and Billing.
        exact: false,
        // Reached through the settings tabs below the page title (#292).
        pages: [
          {
            title: "general",
            href: pathsConfig.dashboard.user.settings.index,
            icon: <Icons.Settings />,
          },
          {
            title: "security",
            href: pathsConfig.dashboard.user.settings.security,
            icon: <Icons.Lock />,
          },
          {
            title: "billing",
            href: pathsConfig.dashboard.user.settings.billing,
            icon: <Icons.CreditCard />,
          },
        ],
      },
    ],
  },
];

/** Private area: never indexed (also disallowed in robots.txt). */
export const metadata = noindexMetadata;

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const defaultOpen = await getSidebarDefaultOpen();

  return (
    <SidebarProvider defaultOpen={defaultOpen}>
      <SkipLink />
      <Suspense fallback={<WorkspaceSkeleton />}>
        <UserWorkspace>{children}</UserWorkspace>
      </Suspense>
    </SidebarProvider>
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
 * together. As separate boundaries the page could hydrate first and open a
 * modal (which marks the rest of the page aria-hidden) or navigate before
 * the sidebar hydrated, and the sidebar no longer matched the server HTML.
 */
async function UserWorkspace({ children }: { children: React.ReactNode }) {
  const session = await getSession();

  if (!session?.user) {
    return redirect(pathsConfig.auth.login);
  }

  const { user } = session;

  const queryClient = getQueryClient();
  // Awaited on purpose: a streamed (pending) summary can resolve before the
  // client hydrates, so the account switcher would render the plan where the
  // server rendered its skeleton.
  await queryClient.query({
    ...billing.queries.summary.get(user.id),
    queryFn: () =>
      handle(api.billing.summary.$get, {
        schema: getBillingSummaryResponseSchema,
      })({
        query: {
          referenceId: user.id,
        },
      }),
  });

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <DashboardSidebar menu={menu} />
      <SidebarInset id="main" tabIndex={-1} className="outline-none">
        <DashboardActionBar
          menu={menu}
          user={user}
          latestChangelogAt={getLatestChangelogAt(await getLocale())}
        />
        <DashboardInset>{children}</DashboardInset>
      </SidebarInset>
    </HydrationBoundary>
  );
}
