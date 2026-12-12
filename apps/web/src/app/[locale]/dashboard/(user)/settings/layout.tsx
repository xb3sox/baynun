import { getPathname } from "@workspace/i18n";

import { pathsConfig } from "~/config/paths";
import { getLocale, getTranslation } from "~/lib/i18n";
import { SettingsTabsProvider } from "~/modules/common/layout/dashboard/settings-tabs";
import { SettingsNav } from "~/modules/organization/settings/settings-nav";

/**
 * Account settings share one set of section tabs, shown below each page's
 * title like the workspace settings (#292).
 */
export default async function AccountSettingsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [{ t }, locale] = await Promise.all([
    getTranslation({ ns: "common" }),
    getLocale(),
  ]);
  const { settings } = pathsConfig.dashboard.user;
  const sections = [
    { id: "general", label: t("general"), path: settings.index },
    { id: "security", label: t("security"), path: settings.security },
    { id: "billing", label: t("billing"), path: settings.billing },
  ].map(({ id, label, path }) => ({
    id,
    label,
    href: getPathname({ locale, path }),
  }));

  return (
    <SettingsTabsProvider
      tabs={
        <SettingsNav
          label={t("settings")}
          hint={t("settingsNavHint")}
          sections={sections}
        />
      }
    >
      {children}
    </SettingsTabsProvider>
  );
}
