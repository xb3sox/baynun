"use client";

import * as React from "react";
import { memo } from "react";
import { useTranslation } from "react-i18next";

import { ThemeFont, ThemeMode, ThemeRadius, cn } from "@workspace/ui";

import { Button } from "#components/button";
import { Icons } from "#components/icons";
import { Slider } from "#components/slider";

import type { ThemeConfig } from "@workspace/ui";

interface ThemeCustomizerProps {
  readonly config: ThemeConfig;
  readonly defaultConfig?: ThemeConfig;
  readonly onChange: (config: ThemeConfig) => void;
}

// Kept here for existing imports; lives in a hook file so it can be used
// without pulling the customizer (sliders) into a bundle.
export { useThemeModeShortcut } from "#hooks/use-theme-mode-shortcut";

const MODE_ICONS = {
  [ThemeMode.LIGHT]: Icons.Sun,
  [ThemeMode.DARK]: Icons.Moon,
  [ThemeMode.SYSTEM]: Icons.SunMoon,
} as const;

const getRadiusIndex = (radius: ThemeRadius | undefined) => {
  const index = Object.values(ThemeRadius).indexOf(
    radius ?? ThemeRadius.MEDIUM,
  );

  return index === -1
    ? Object.values(ThemeRadius).indexOf(ThemeRadius.MEDIUM)
    : index;
};

export const ThemeCustomizer = memo<ThemeCustomizerProps>(
  ({ config, onChange }) => {
    const { t } = useTranslation("common");
    const radius = config.radius ?? ThemeRadius.MEDIUM;
    const radiusIndex = getRadiusIndex(radius);

    return (
      <div className="flex flex-1 flex-col items-center space-y-4 md:space-y-6">
        <div className="w-full space-y-1.5">
          <span className="text-sm font-medium">{t("theme.mode.label")}</span>
          <div
            role="group"
            aria-label={t("theme.mode.label")}
            className="grid grid-cols-3 gap-2"
          >
            {Object.values(ThemeMode).map((mode) => {
              const isActive = config.mode === mode;
              const Icon = MODE_ICONS[mode];

              return (
                <Button
                  variant="outline"
                  key={mode}
                  size="sm"
                  aria-pressed={isActive}
                  onClick={() => onChange({ ...config, mode })}
                  className={cn(
                    "h-auto min-h-11 flex-col gap-1 px-1 py-2 text-sm whitespace-normal",
                    isActive && "border-primary dark:border-primary border-2",
                  )}
                >
                  <Icon aria-hidden className="size-4 shrink-0" />
                  {t(`theme.mode.${mode}`)}
                </Button>
              );
            })}
          </div>
        </div>
        <div className="w-full space-y-3">
          <span className="text-sm font-medium">{t("theme.radius.label")}</span>
          <Slider
            min={0}
            max={Object.values(ThemeRadius).length - 1}
            step={1}
            value={[radiusIndex]}
            thumbProps={{
              "aria-label": t("theme.radius.label"),
              "aria-valuetext": t(`theme.radius.${radius}`),
            }}
            className="min-h-8"
            onValueChange={(value) => {
              const nextIndex = Array.isArray(value) ? value[0] : value;
              const nextRadius = Object.values(ThemeRadius)[Number(nextIndex)];

              if (nextRadius) {
                onChange({ ...config, radius: nextRadius });
              }
            }}
          />
        </div>
        <div className="w-full space-y-1.5">
          <span className="text-sm font-medium">{t("theme.font.label")}</span>
          <div
            role="group"
            aria-label={t("theme.font.label")}
            className="flex gap-2"
          >
            {Object.values(ThemeFont).map((font) => {
              const isActive = config.font === font;
              return (
                <Button
                  variant="outline"
                  size="sm"
                  aria-pressed={isActive}
                  key={font}
                  onClick={() => onChange({ ...config, font })}
                  className={cn(
                    "min-h-11 flex-1 gap-2 text-xs capitalize",
                    isActive && "border-primary dark:border-primary border-2",
                  )}
                  style={{
                    fontFamily:
                      font === ThemeFont.SANS
                        ? "var(--font-arabic), var(--font-latin), sans-serif"
                        : `var(--font-${font})`,
                  }}
                >
                  <span aria-hidden className="text-base leading-none">
                    {"Ag"}
                  </span>
                  {t(`theme.font.${font}`)}
                </Button>
              );
            })}
          </div>
        </div>
      </div>
    );
  },
);

ThemeCustomizer.displayName = "ThemeCustomizer";
