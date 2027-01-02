import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { Suspense } from "react";

import { getBillingSummaryResponseSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
import { Icons } from "@workspace/ui-web/icons";
import { SidebarInset, SidebarProvider } from "@workspace/ui-web/sidebar";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getOrganization, getSession } from "~/lib/auth/server";
import { getLocale, getTranslation } from "~/lib/i18n";
import { noindexMetadata } from "~/lib/metadata";
import { getQueryClient } from "~/lib/query/server";
import { getSidebarDefaultOpen } from "~/lib/sidebar";
import { billing } from "~/modules/billing/lib/api";
import { getLatestChangelogAt } from "~/modules/changelog/entries";
import { DashboardActionBar } from "~/modules/common/layout/dashboard/action-bar";
import { DashboardInset } from "~/modules/common/layout/dashboard/inset";
import { ShellSkeleton } from "~/modules/common/layout/dashboard/shell-skeleton";
import { DashboardSidebar } from "~/modules/common/layout/dashboard/sidebar/index";
import { SignInRedirect } from "~/modules/common/session/sign-in-redirect";
import { SkipLink } from "~/modules/common/skip-link";

const menu = [
  {
    items: [
      {
        title: "yourWorkspaces",
        href: pathsConfig.dashboard.user.index,
        icon: <Icons.Building />,
      },
      {
        title: "accountSettings",
        href: pathsConfig.dashboard.user.settings.index,
        icon: <Icons.Settings />,
        // Stays current (and keeps its breadcrumb) on Security and Billing.
        exact: false,
        // Reached through the settings tabs below the page title (#292).
        pages: [
          {
            title: "shell.profile",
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
      <Suspense
        fallback={
          <ShellSkeleton
            menu={[{ items: 1 }, { items: 1 }, { items: 1, isFoot: true }]}
          />
        }
      >
        <UserWorkspace>{children}</UserWorkspace>
      </Suspense>
    </SidebarProvider>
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
    return <SignInRedirect />;
  }

  const { user } = session;
  // Where they came from, so the account pages have a way back.
  const lastId = session.session.activeOrganizationId;
  const [lastWorkspace, { t }] = await Promise.all([
    lastId ? getOrganization({ id: lastId }) : null,
    getTranslation({ ns: "common" }),
  ]);
  const items = lastWorkspace
    ? [
        {
          items: [
            {
              title: t("shell.backTo", {
                name: `\u2068${lastWorkspace.name}\u2069`,
              }),
              // A long name in the other direction would push "Back to" out.
              display: (
                <span className="flex gap-1">
                  <span className="shrink-0">
                    {t("shell.backTo", { name: "" }).trimEnd()}
                  </span>
                  <bdi className="min-w-0 truncate">{lastWorkspace.name}</bdi>
                </span>
              ),
              href: pathsConfig.dashboard.organization(lastWorkspace.slug)
                .index,
              icon: <Icons.ArrowLeft className="rtl:-scale-x-100" />,
            },
          ],
        },
        ...menu,
      ]
    : menu;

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
      <DashboardSidebar menu={items} />
      <SidebarInset id="main" tabIndex={-1} className="outline-none">
        <DashboardActionBar
          menu={items}
          user={user}
          // No workspace is open here. The menu leads back to them.
          switcher={false}
          latestChangelogAt={getLatestChangelogAt(await getLocale())}
        />
        <DashboardInset>{children}</DashboardInset>
      </SidebarInset>
    </HydrationBoundary>
  );
}
