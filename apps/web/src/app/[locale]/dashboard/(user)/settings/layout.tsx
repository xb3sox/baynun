import { getPathname } from "@workspace/i18n";

import { pathsConfig } from "~/config/paths";
import { getLocale, getTranslation } from "~/lib/i18n";
import { SettingsFrame } from "~/modules/common/layout/dashboard/settings-tabs";
import { SettingsNav } from "~/modules/organization/settings/settings-nav";

/** Account settings share one section list, like the workspace settings (#292). */
export default async function AccountSettingsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [{ t }, locale] = await Promise.all([
    getTranslation({ ns: ["common", "auth"] }),
    getLocale(),
  ]);
  const { settings } = pathsConfig.dashboard.user;
  const sections = [
    {
      id: "general",
      label: t("auth:account.settings.profile"),
      path: settings.index,
    },
    { id: "security", label: t("security"), path: settings.security },
    { id: "billing", label: t("billing"), path: settings.billing },
  ].map(({ id, label, path }) => ({
    id,
    label,
    href: getPathname({ locale, path }),
  }));

  return (
    <SettingsFrame
      nav={
        <SettingsNav
          label={t("settings")}
          hint={t("settingsNavHint")}
          sections={sections}
        />
      }
    >
      {children}
    </SettingsFrame>
  );
}
