"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { ErrorRetry } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { errorKeyOf } from "~/modules/common/records/errors";
import { Bone } from "~/modules/common/states/skeletons";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { missions } from "../lib/api";
import { MissionsList, MissionsListSkeleton } from "./missions-list";

/** The title and its button on one line, on a phone too. */
const HEADER_CLASS =
  "max-sm:[&>div]:min-h-11 max-sm:[&>div]:flex-row max-sm:[&>div]:items-center max-sm:[&>div]:justify-between";

/**
 * Missions (issue #647, API #533): follow-ups with a segment of contacts
 * until each one meets the goal, declines, opts out or reaches the limit.
 * This page lists them; each has its own page for drafts and results.
 */
export function MissionsView() {
  const { activeOrganization } = useActiveOrganization();
  if (!activeOrganization) return <MissionsSkeleton />;
  return (
    <Missions
      organizationId={activeOrganization.id}
      organizationSlug={activeOrganization.slug}
    />
  );
}

export function MissionsSkeleton() {
  const { t } = useTranslation("dashboard");
  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <PageHeader
        title={t("missions.title")}
        description={t("missions.about")}
        actions={<Bone className="h-11 w-32 rounded-md md:h-9" />}
        className={HEADER_CLASS}
      />
      <div role="status">
        <span className="sr-only">{t("records.loading")}</span>
        <MissionsListSkeleton />
      </div>
    </div>
  );
}

export function Missions({
  organizationId,
  organizationSlug,
}: {
  organizationId: string;
  organizationSlug: string;
}) {
  const { t } = useTranslation("dashboard");
  const paths = pathsConfig.dashboard.organization(organizationSlug);
  const query = useQuery(missions.queries.list(organizationId));
  const newMission = (
    <Button nativeButton={false} render={<Link href={paths.newMission} />}>
      <Icons.Plus aria-hidden />
      {t("missions.new")}
    </Button>
  );

  if (query.isPending) return <MissionsSkeleton />;
  if (query.data?.missions.length === 0) {
    return (
      <div className="flex w-full min-w-0 flex-col gap-6">
        <PageHeader title={t("missions.title")} className={HEADER_CLASS} />
        <EmptyState
          icon={<Icons.Send />}
          title={t("missions.emptyTitle")}
          description={t("missions.empty")}
        >
          {newMission}
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <PageHeader
        title={t("missions.title")}
        description={t("missions.about")}
        actions={newMission}
        className={HEADER_CLASS}
      />
      {query.data ? (
        <MissionsList
          organizationId={organizationId}
          rows={query.data.missions}
          hrefFor={paths.mission}
        />
      ) : (
        <ErrorRetry
          title={t("missions.loadError")}
          description={
            errorKeyOf(query.error) === "errorForbidden"
              ? t("records.errorForbidden")
              : t("loadError.fix")
          }
          retryLabel={t("records.retry")}
          onRetry={() => query.refetch()}
        />
      )}
    </div>
  );
}
