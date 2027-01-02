"use client";

import { useTheme } from "next-themes";

import { LocaleLabel, config, useTranslation } from "@workspace/i18n";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { useLocaleSwitch } from "~/modules/common/i18n/controls";

import { canUseNav } from "../nav/config";

import type { PaletteEntry } from "./entries";
import type { MemberRole } from "@workspace/auth";

/** An action goes to a page, or does something here. */
export interface PaletteAction extends PaletteEntry {
  readonly run?: () => void;
}

const THEMES = [
  { mode: "light", icon: <Icons.Sun /> },
  { mode: "dark", icon: <Icons.Moon /> },
  { mode: "system", icon: <Icons.SunMoon /> },
] as const;

const action = (
  id: string,
  label: string,
  icon: React.ReactNode,
  does: { href: string } | { run: () => void },
): PaletteAction => ({
  id: `action:${id}`,
  label,
  icon,
  group: "actions",
  href: "",
  ...does,
});

/**
 * What can be done from anywhere. Everything here also has its own place: the
 * agents page, the team page, the switcher and the account menu. What the role
 * may not do is left out, as the API would refuse it.
 */
export function usePaletteActions({
  slug,
  role,
  onCreateWorkspace,
}: {
  /** The open workspace, if any. */
  readonly slug: string | undefined;
  readonly role: MemberRole;
  readonly onCreateWorkspace: () => void;
}): PaletteAction[] {
  const { t, i18n } = useTranslation("common");
  const { theme, setTheme } = useTheme();
  const switchLocale = useLocaleSwitch();

  const workspace = slug ? pathsConfig.dashboard.organization(slug) : null;
  const { marketing, dashboard } = pathsConfig;

  return [
    ...(workspace && canUseNav("admin", role)
      ? [
          action(
            "agent",
            t("shell.palette.createAgent"),
            <Icons.MessagesSquare />,
            { href: workspace.agents.new },
          ),
          action("invite", t("shell.palette.invite"), <Icons.UserRoundPlus />, {
            href: workspace.members,
          }),
        ]
      : []),
    action("workspace", t("shell.palette.createWorkspace"), <Icons.Plus />, {
      run: onCreateWorkspace,
    }),
    action("account", t("accountSettings"), <Icons.Settings />, {
      href: dashboard.user.settings.index,
    }),
    action("news", t("shell.whatsNew"), <Icons.Gift />, {
      href: marketing.changelog.index,
    }),
    action("docs", t("docs.label"), <Icons.BookOpen />, {
      href: marketing.docs.index,
    }),
    action("help", t("shell.help"), <Icons.LifeBuoy />, {
      href: marketing.contact,
    }),
    ...THEMES.filter(({ mode }) => mode !== theme).map(({ mode, icon }) =>
      action(
        `theme-${mode}`,
        t("shell.palette.themeTo", { mode: t(`theme.mode.${mode}`) }),
        icon,
        { run: () => setTheme(mode) },
      ),
    ),
    ...config.locales
      .filter((locale) => locale !== i18n.language)
      .map((locale) =>
        action(
          `language-${locale}`,
          t("shell.palette.languageTo", { language: LocaleLabel[locale] }),
          <Icons.Globe2 />,
          {
            run: () => {
              void switchLocale(locale).then(() => i18n.changeLanguage(locale));
            },
          },
        ),
      ),
  ];
}
