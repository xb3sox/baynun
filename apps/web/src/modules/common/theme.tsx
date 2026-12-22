"use client";

import { useTheme } from "next-themes";
import { useCallback, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { useThemeModeShortcut } from "@workspace/ui-web/hooks/use-theme-mode-shortcut";
import { Icons } from "@workspace/ui-web/icons";

import { appConfig } from "~/config/app";
import { useThemeConfig } from "~/lib/providers/theme";

import type { ThemePanel as ThemePanelType } from "./theme-panel";
import type { ThemeConfig, ThemeMode } from "@workspace/ui";

const loadPanel = () => import("./theme-panel");

const Trigger = (props: React.ComponentProps<typeof Button>) => {
  const { t } = useTranslation("common");
  return (
    <Button variant="outline" className="min-h-11" {...props}>
      <Icons.PaintBucket aria-hidden className="text-primary size-4" />
      {t("theme.customization.label")}
    </Button>
  );
};

const ThemeControls = () => {
  const { config, setConfig } = useThemeConfig();
  const { setTheme, theme } = useTheme();
  // The panel (popover/drawer, sliders) loads on first open; until then the
  // trigger alone is rendered and stays focusable while the panel loads.
  const [Panel, setPanel] = useState<typeof ThemePanelType | null>(null);
  const [open, setOpen] = useState(false);

  const openPanel = async () => {
    try {
      const { ThemePanel } = await loadPanel();
      setPanel(() => ThemePanel);
      setOpen(true);
    } catch {
      // Chunk failed to load (offline): the trigger stays; a retry reloads.
    }
  };

  const onChange = useCallback(
    (config: ThemeConfig) => {
      setConfig(config);
      setTheme(config.mode);
    },
    [setConfig, setTheme],
  );

  useThemeModeShortcut(
    {
      ...config,
      mode: (theme as ThemeMode | undefined) ?? appConfig.theme.mode,
    },
    onChange,
  );

  if (!Panel) {
    // Same popup semantics as the panel's trigger, before the panel loads.
    return (
      <Trigger
        aria-haspopup="dialog"
        aria-expanded={false}
        onClick={() => void openPanel()}
      />
    );
  }

  return <Panel open={open} onOpenChange={setOpen} render={<Trigger />} />;
};

export { ThemeControls };
