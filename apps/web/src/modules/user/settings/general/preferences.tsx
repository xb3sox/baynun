"use client";

import { useTheme } from "next-themes";
import { useSyncExternalStore } from "react";

import { useTranslation } from "@workspace/i18n";
import { Segmented } from "@workspace/ui-web/segmented";
import { SettingRow } from "@workspace/ui-web/setting-row";

import { I18nControls } from "~/modules/common/i18n/controls";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";

const MODES = ["light", "dark", "system"] as const;
type Mode = (typeof MODES)[number];

const isMode = (value: unknown): value is Mode =>
  MODES.some((mode) => mode === value);

const subscribe = () => () => undefined;

/** The language and the colours. Both change the page the moment they are picked. */
export const Preferences = () => {
  const { t } = useTranslation(["common", "auth"]);
  const { theme, setTheme } = useTheme();
  // The choice lives in this browser: the server does not know it.
  const isInBrowser = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );

  return (
    <SettingsCard>
      <SettingsCardHeader>
        <SettingsCardTitle>
          {t("account.settings.preferences")}
        </SettingsCardTitle>
        <SettingsCardDescription>
          {t("account.settings.preferencesNote")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent>
        <SettingRow label={t("language.label")}>
          <div className="w-44">
            <I18nControls />
          </div>
        </SettingRow>
        <SettingRow label={t("theme.title")}>
          <Segmented<Mode>
            label={t("theme.title")}
            value={isInBrowser && isMode(theme) ? theme : "system"}
            onChange={setTheme}
            options={MODES.map((mode) => ({
              value: mode,
              label: t(`theme.mode.${mode}`),
            }))}
          />
        </SettingRow>
      </SettingsCardContent>
    </SettingsCard>
  );
};
