"use client";

import { useParams, usePathname } from "next/navigation";
import { useEffect } from "react";

import { useTranslation } from "@workspace/i18n";
import { captureException } from "@workspace/monitoring-web";

import { pathsConfig } from "~/config/paths";
import { AnalyticsError } from "~/modules/analytics/components/analytics-error";
import { AnalyticsFrame } from "~/modules/analytics/components/analytics-frame";
import { AnalyticsTabs } from "~/modules/analytics/components/analytics-tabs";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";

/**
 * `error.tsx` of both Analytics pages. The title and the tabs stay, so the
 * person knows where they are and can open the other page.
 */
export function AnalyticsPageError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const { organization } = useParams<{ organization: string }>();
  const pathname = usePathname();
  const isTeam = pathname.endsWith(
    pathsConfig.dashboard.organization(organization).analyticsTeam,
  );

  useEffect(() => {
    captureException(error);
  }, [error]);

  return (
    <AnalyticsFrame
      header={
        <PageHeader title={t("analytics.heading")}>
          <AnalyticsTabs
            t={t}
            slug={organization}
            current={isTeam ? "team" : "overview"}
          />
        </PageHeader>
      }
    >
      <AnalyticsError
        title={t(
          isTeam ? "analytics.team.error.title" : "analytics.error.title",
        )}
        onRetry={retry}
      />
    </AnalyticsFrame>
  );
}
