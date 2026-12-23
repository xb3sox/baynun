"use client";

import { useTheme } from "next-themes";

import { useTranslation } from "@workspace/i18n";
import { useBreakpoint } from "@workspace/ui-web";
import { Button } from "@workspace/ui-web/button";
import { Drawer, DrawerTrigger, DrawerContent } from "@workspace/ui-web/drawer";
import { Icons } from "@workspace/ui-web/icons";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "@workspace/ui-web/popover";
import { ThemeCustomizer } from "@workspace/ui-web/theme";

import { appConfig } from "~/config/app";
import { useThemeConfig } from "~/lib/providers/theme";

import type { ThemeConfig, ThemeMode } from "@workspace/ui";

/**
 * The theme panel (popover on desktop, drawer below md). Loaded on demand by
 * `ThemeControls`, so the marketing footer ships only its trigger button.
 */
export const ThemePanel = ({
  open,
  onOpenChange,
  render,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  render: React.ReactElement;
}) => {
  const isDesktop = useBreakpoint("md");
  const { t } = useTranslation("common");
  const label = t("theme.customization.label");
  const content = <Customizer onClose={() => onOpenChange(false)} />;

  if (isDesktop) {
    return (
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger render={render} />
        <PopoverContent
          aria-label={label}
          align="end"
          className="max-h-[85dvh] w-88 overflow-y-auto rounded-lg p-5"
        >
          {content}
        </PopoverContent>
      </Popover>
    );
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerTrigger render={render} />
      <DrawerContent
        aria-label={label}
        className="p-4 pt-0 pb-[max(1rem,env(safe-area-inset-bottom))]"
      >
        <div className="space-y-4 pt-4">{content}</div>
      </DrawerContent>
    </Drawer>
  );
};

const Customizer = ({ onClose }: { onClose: () => void }) => {
  const { t } = useTranslation("common");
  const { config, setConfig } = useThemeConfig();
  const { setTheme: setMode, theme: mode } = useTheme();

  const onChange = (config: ThemeConfig) => {
    setConfig(config);
    setMode(config.mode);
  };

  return (
    <>
      <div className="flex items-center gap-1">
        <h2 className="me-auto text-base font-semibold">
          {t("theme.customization.label")}
        </h2>
        <Button
          variant="ghost"
          size="icon-lg"
          onClick={() => {
            onChange(appConfig.theme);
          }}
        >
          <Icons.Undo2 aria-hidden className="size-4" />
          <span className="sr-only">{t("reset")}</span>
        </Button>
        <Button
          variant="ghost"
          size="icon-lg"
          onClick={onClose}
          aria-label={t("close")}
        >
          <Icons.X aria-hidden className="size-4" />
        </Button>
      </div>
      <ThemeCustomizer
        defaultConfig={appConfig.theme}
        config={{
          ...config,
          mode: (mode as ThemeMode | undefined) ?? appConfig.theme.mode,
        }}
        onChange={onChange}
      />
    </>
  );
};
