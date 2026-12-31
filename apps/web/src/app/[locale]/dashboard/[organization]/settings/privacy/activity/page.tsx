import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { getOrganization } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";
import { TurboLink } from "~/modules/common/turbo-link";
import {
  ActivityLog,
  ActivitySkeleton,
} from "~/modules/organization/activity/activity-log";
import { canReadActivity } from "~/modules/organization/activity/lib/access";
import { getSettingsAccess } from "~/modules/organization/lib/settings-access";
import { TwoFactorBlockNotice } from "~/modules/organization/settings/edit-two-factor-policy";

export const generateMetadata = getMetadata({
  title: "organization:activity.title",
  description: "organization:activity.description",
});

/** Settings → Data & privacy → Audit log, for owners and admins. */
export default async function ActivityPage({
  params,
}: {
  params: Promise<{ organization: string }>;
}) {
  const { organization } = await params;
  const activeOrganization = await getOrganization({ slug: organization });
  const { t } = await getTranslation({ ns: "organization" });

  if (!activeOrganization) {
    return notFound();
  }

  const paths = pathsConfig.dashboard.organization(activeOrganization.slug);

  return (
    <>
      <div className="flex flex-col gap-3">
        <TurboLink
          href={paths.settings.privacy}
          className="text-muted-foreground hover:text-foreground focus-visible:outline-ring inline-flex min-h-6 items-center gap-1 self-start rounded-sm text-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid"
        >
          <Icons.ArrowLeft aria-hidden className="size-4 rtl:rotate-180" />
          {t("activity.back")}
        </TurboLink>
        <SettingsHeading title={t("activity.title")} />
      </div>
      <Suspense fallback={<ActivitySkeleton />}>
        <ActivityBody organizationId={activeOrganization.id} />
      </Suspense>
    </>
  );
}

/** Who may read the log is decided here, so nobody else's page asks for it. */
async function ActivityBody({ organizationId }: { organizationId: string }) {
  const [{ role, isBlocked, queryClient }, { t }] = await Promise.all([
    getSettingsAccess(organizationId),
    getTranslation({ ns: "organization" }),
  ]);

  if (!canReadActivity(role)) {
    return <EmptyState icon={<Icons.Lock />} title={t("activity.noAccess")} />;
  }
  if (isBlocked) {
    return (
      <HydrationBoundary state={dehydrate(queryClient)}>
        <TwoFactorBlockNotice organizationId={organizationId} />
      </HydrationBoundary>
    );
  }
  return <ActivityLog organizationId={organizationId} />;
}
