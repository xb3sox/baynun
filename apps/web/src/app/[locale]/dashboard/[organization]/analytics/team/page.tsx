import { notFound } from "next/navigation";

import { getOrganization } from "~/lib/auth/server";
import { getMetadata } from "~/lib/metadata";
import { TeamPerformanceView } from "~/modules/analytics/components/team-performance-view";

export const generateMetadata = getMetadata({
  title: "dashboard:analytics.tabs.team",
  description: "dashboard:analytics.team.description",
});

const first = (value: string | string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value) || null;

/** Issue #519: per team member and per team numbers for a date range. */
export default async function TeamPerformancePage({
  params,
  searchParams,
}: {
  params: Promise<{ organization: string }>;
  searchParams: Promise<{
    from?: string | string[];
    to?: string | string[];
  }>;
}) {
  const [{ organization }, query] = await Promise.all([params, searchParams]);
  const activeOrganization = await getOrganization({ slug: organization });
  if (!activeOrganization) return notFound();

  // Days in the workspace's time zone; the view and the API check them.
  return (
    <TeamPerformanceView
      slug={organization}
      organizationId={activeOrganization.id}
      from={first(query.from)}
      to={first(query.to)}
    />
  );
}
