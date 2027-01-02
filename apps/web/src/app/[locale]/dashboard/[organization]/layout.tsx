import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { Suspense } from "react";

import { getBillingSummaryResponseSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
import { MemberRole } from "@workspace/auth";
import { SidebarInset, SidebarProvider } from "@workspace/ui-web/sidebar";

import { firstPaint } from "~/lib/api/first-paint";
import { rateLimitRetryAfter } from "~/lib/api/rate-limit";
import { api } from "~/lib/api/server";
import {
  getMemberByUserId,
  getOrganization,
  getSession,
} from "~/lib/auth/server";
import { getLocale } from "~/lib/i18n";
import { noindexMetadata } from "~/lib/metadata";
import { getQueryClient } from "~/lib/query/server";
import { getSidebarDefaultOpen } from "~/lib/sidebar";
import { AgreementPrompt } from "~/modules/agreement/agreement-prompt";
import { billing } from "~/modules/billing/lib/api";
import { getLatestChangelogAt } from "~/modules/changelog/entries";
import { DashboardActionBar } from "~/modules/common/layout/dashboard/action-bar";
import { DashboardInset } from "~/modules/common/layout/dashboard/inset";
import { buildOrganizationMenu } from "~/modules/common/layout/dashboard/nav/build-menu";
import { toNavRole } from "~/modules/common/layout/dashboard/nav/config";
import { ShellSkeleton } from "~/modules/common/layout/dashboard/shell-skeleton";
import { DashboardSidebar } from "~/modules/common/layout/dashboard/sidebar/index";
import { SignInRedirect } from "~/modules/common/session/sign-in-redirect";
import { SkipLink } from "~/modules/common/skip-link";
import { RateLimited } from "~/modules/common/states/rate-limited";
import { SegmentLoading } from "~/modules/common/states/segment-loading";
import { inbox } from "~/modules/inbox/lib/api";
import { NOTIFICATION_PAGE } from "~/modules/inbox/lib/notifications";
import { ActiveOrganizationProvider } from "~/modules/organization/hooks/active-organization-context";
import { organization } from "~/modules/organization/lib/api";
import { NoAccess } from "~/modules/organization/no-access";

/** Private area: never indexed (also disallowed in robots.txt). */
export const metadata = noindexMetadata;

export default async function DashboardLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{
    organization: string;
  }>;
}) {
  const defaultOpen = await getSidebarDefaultOpen();

  return (
    <SidebarProvider defaultOpen={defaultOpen}>
      <SkipLink />
      <Suspense fallback={<ShellSkeleton menu={MENU_SHAPE} bell />}>
        <OrganizationWorkspace params={params}>
          {children}
        </OrganizationWorkspace>
      </Suspense>
    </SidebarProvider>
  );
}

/** Home and Inbox, the customer pages, agents and analytics, settings. */
const MENU_SHAPE = [
  { items: 2 },
  { items: 4 },
  { items: 2 },
  { items: 1, isFoot: true },
] as const;

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;

/** Null when they are not in it, or when there is no such workspace. */
async function getWorkspace(session: Session, organizationSlug: string) {
  const { user } = session;
  const activeOrganization = await getOrganization({ slug: organizationSlug });

  if (!activeOrganization) return null;

  const member = await getMemberByUserId({
    organizationId: activeOrganization.id,
    userId: user.id,
  });
  const role = toNavRole(member?.role);
  const items = buildOrganizationMenu({ slug: organizationSlug, role });

  // Owners only, and never support staff signed in as one (#1031).
  const asksAgreement =
    !session.session.impersonatedBy &&
    !!member?.role.split(",").includes(MemberRole.OWNER);

  return {
    role,
    activeOrganization,
    items,
    asksAgreement,
  };
}

/**
 * The sidebar, action bar and page stream as one Suspense boundary, so they
 * hydrate together and the page (a nested boundary) never hydrates before
 * the sidebar. As separate boundaries the page could hydrate and navigate
 * first; React then hydrated the sidebar and breadcrumbs under the new
 * pathname, which no longer matched the server HTML (React #418).
 *
 * The page also gets the server-resolved organization (see
 * useActiveOrganization) and the seeded query cache.
 */
async function OrganizationWorkspace({
  params,
  children,
}: {
  params: Promise<{ organization: string }>;
  children: React.ReactNode;
}) {
  const session = await getSession();
  if (!session?.user) return <SignInRedirect />;
  const { user } = session;
  const organizationSlug = (await params).organization;
  const workspace = await getWorkspace(session, organizationSlug);
  if (!workspace) return <NoAccess user={user} />;
  const { role, activeOrganization, items, asksAgreement } = workspace;

  const queryClient = getQueryClient();
  queryClient.setQueryData(
    organization.queries.get({ slug: organizationSlug }).queryKey,
    activeOrganization,
  );
  queryClient.setQueryData(
    organization.queries.get({ id: activeOrganization.id }).queryKey,
    activeOrganization,
  );
  // Awaited on purpose: a streamed (pending) summary can resolve before the
  // client hydrates, so the account switcher would render the plan where the
  // server rendered its skeleton.
  const summary = await api.billing.summary.$get({
    query: { referenceId: activeOrganization.id },
  });
  // Rate limited: render an inline retry state in place of the page, not
  // the full error page. The summary is left to the client query.
  const retryAfterSeconds = rateLimitRetryAfter(summary);
  if (retryAfterSeconds === null) {
    queryClient.setQueryData(
      billing.queries.summary.get(activeOrganization.id).queryKey,
      await handle(() => Promise.resolve(summary), {
        schema: getBillingSummaryResponseSchema,
      })(),
    );
  }
  // First paint of the Inbox badge and the notification bell; on failure the
  // client queries fetch them. Read the same way, in parallel.
  const [counts, notifications] = await Promise.all([
    firstPaint(
      api.organizations[":id"].inbox.counts.$get({
        param: { id: activeOrganization.id },
      }),
    ),
    firstPaint(
      api.organizations[":id"].inbox.notifications.$get({
        param: { id: activeOrganization.id },
        query: { unread: "true", limit: String(NOTIFICATION_PAGE) },
      }),
    ),
  ]);
  if (counts) {
    queryClient.setQueryData(
      inbox.queries.counts(activeOrganization.id).queryKey,
      counts,
    );
  }
  if (notifications) {
    queryClient.setQueryData(
      inbox.queries.notifications(activeOrganization.id).queryKey,
      notifications,
    );
  }

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <DashboardSidebar menu={items} organization={activeOrganization} />
      {asksAgreement && <AgreementPrompt userId={user.id} />}
      <SidebarInset id="main" tabIndex={-1} className="outline-none">
        <DashboardActionBar
          menu={items}
          user={user}
          role={role}
          organization={activeOrganization}
          latestChangelogAt={getLatestChangelogAt(await getLocale())}
        />
        <DashboardInset>
          <ActiveOrganizationProvider organization={activeOrganization}>
            {retryAfterSeconds === null ? (
              <Suspense fallback={<SegmentLoading shape="page" />}>
                {children}
              </Suspense>
            ) : (
              <RateLimited retryAfterSeconds={retryAfterSeconds} />
            )}
          </ActiveOrganizationProvider>
        </DashboardInset>
      </SidebarInset>
    </HydrationBoundary>
  );
}
