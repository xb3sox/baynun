import { notFound } from "next/navigation";
import { Suspense } from "react";

import { getPathname, isKey } from "@workspace/i18n";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import {
  getMemberByUserId,
  getOrganization,
  getSession,
} from "~/lib/auth/server";
import { getLocale, getTranslation } from "~/lib/i18n";
import {
  getSettingsNav,
  toNavRole,
} from "~/modules/common/layout/dashboard/nav/config";
import { SettingsTabsProvider } from "~/modules/common/layout/dashboard/settings-tabs";
import { SettingsNav } from "~/modules/organization/settings/settings-nav";

import type { SettingsSection } from "~/modules/organization/settings/settings-nav";

/**
 * Every settings section shares one sub-nav, built from the nav config for the
 * member's role. Each page's `SettingsHeading` shows it below the title
 * (#292). The nav loads in its own Suspense boundary so `children` (wrapped
 * in `loading.tsx`) shows the settings skeleton straight away.
 */
export default function SettingsLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ organization: string }>;
}) {
  return (
    <SettingsTabsProvider
      tabs={
        <Suspense fallback={<SettingsNavSkeleton />}>
          <SettingsSubNav params={params} />
        </Suspense>
      }
    >
      {children}
    </SettingsTabsProvider>
  );
}

function SettingsNavSkeleton() {
  return (
    <div aria-hidden className="flex h-11 w-full gap-1 border-b pt-1">
      {Array.from({ length: 4 }, (_, i) => (
        <Skeleton key={i} className="h-8 w-20" />
      ))}
    </div>
  );
}

async function SettingsSubNav({
  params,
}: {
  params: Promise<{ organization: string }>;
}) {
  const { organization } = await params;
  const [activeOrganization, session, locale] = await Promise.all([
    getOrganization({ slug: organization }),
    getSession(),
    getLocale(),
  ]);

  if (!activeOrganization) {
    return notFound();
  }

  const member = await getMemberByUserId({
    organizationId: activeOrganization.id,
    userId: session?.user?.id ?? "",
  });
  const { t, i18n } = await getTranslation({ ns: "common" });
  const paths = pathsConfig.dashboard.organization(organization);

  const sections: SettingsSection[] = getSettingsNav(
    toNavRole(member?.role),
  ).map((entry) => {
    const href = entry.href(paths);
    return {
      id: entry.id,
      label: isKey(entry.label, i18n, "common") ? t(entry.label) : entry.label,
      href: getPathname({ locale, path: href }),
    };
  });

  return (
    <SettingsNav
      label={t("settings")}
      hint={t("settingsNavHint")}
      sections={sections}
    />
  );
}
