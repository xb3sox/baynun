import { notFound } from "next/navigation";
import { Suspense } from "react";

import { getPathname, isKey } from "@workspace/i18n";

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
import { SettingsFrame } from "~/modules/common/layout/dashboard/settings-tabs";
import {
  SettingsNav,
  SettingsNavSkeleton,
} from "~/modules/organization/settings/settings-nav";

import type { NavId } from "~/modules/common/layout/dashboard/nav/config";
import type { SettingsSection } from "~/modules/organization/settings/settings-nav";

/** The sections come in small groups: the workspace, its tools, its account. */
const GROUP_STARTS: ReadonlySet<NavId> = new Set<NavId>([
  "channels",
  "billing",
]);

/**
 * Every settings page shares one section list, built from the nav config for
 * the member's role (#292). It loads in its own Suspense boundary so
 * `children` (wrapped in `loading.tsx`) shows the settings skeleton straight
 * away, and it stays while a page loads, fails or is not found.
 */
export default function SettingsLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ organization: string }>;
}) {
  return (
    <SettingsFrame
      nav={
        <Suspense fallback={<SettingsNavSkeleton />}>
          <SettingsSubNav params={params} />
        </Suspense>
      }
    >
      {children}
    </SettingsFrame>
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
      isGroupStart: GROUP_STARTS.has(entry.id),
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
