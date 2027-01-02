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

interface ThemeControlsProps {
  /** Draws the trigger as a plain link with its own words. */
  readonly link?: { readonly label: string; readonly className?: string };
}

const Trigger = ({
  link,
  ...props
}: React.ComponentProps<"button"> & ThemeControlsProps) => {
  const { t } = useTranslation("common");
  if (link) {
    return (
      <button type="button" {...props} className={link.className}>
        {link.label}
        <span className="sr-only">: {t("theme.customization.label")}</span>
      </button>
    );
  }
  return (
    <Button variant="ghost" className="-ms-3.5 min-h-11" {...props}>
      <Icons.PaintBucket aria-hidden className="text-primary size-4" />
      {t("theme.customization.label")}
    </Button>
  );
};

const ThemeControls = ({ link }: ThemeControlsProps) => {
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
        link={link}
        aria-haspopup="dialog"
        aria-expanded={false}
        onClick={() => void openPanel()}
      />
    );
  }

  return (
    <Panel
      open={open}
      onOpenChange={setOpen}
      render={<Trigger link={link} />}
    />
  );
};

export { ThemeControls };
