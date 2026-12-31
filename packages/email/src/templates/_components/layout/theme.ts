import { formatHex, oklch } from "culori";

import { mapValues } from "@workspace/shared/utils";
import { ThemeMode } from "@workspace/ui";

interface Typography {
  fontSize: Record<string, [size: string, lineHeight: string]>;
  fontWeight: Record<string, string>;
}

/**
 * The colours emails use, as OKLCH. They are the emails' own: the app's shared
 * theme still has the look before this one.
 */
const palette = {
  [ThemeMode.LIGHT]: {
    background: [0.9913, 0.0013, 286.4],
    foreground: [0.2069, 0.0098, 285.5],
    card: [1, 0, 0],
    "card-foreground": [0.2069, 0.0098, 285.5],
    primary: [0.4351, 0.2086, 275.2],
    "primary-foreground": [1, 0, 0],
    secondary: [0.959, 0.004, 286.3],
    muted: [0.968, 0.004, 286.3],
    "muted-foreground": [0.4924, 0.0191, 281.9],
    destructive: [0.5245, 0.1911, 24.6],
    "destructive-foreground": [1, 0, 0],
    border: [0.9264, 0.0067, 286.3],
  },
  [ThemeMode.DARK]: {
    background: [0.179, 0.0061, 285.8],
    foreground: [0.962, 0.004, 286.3],
    card: [0.2156, 0.0097, 285.6],
    "card-foreground": [0.962, 0.004, 286.3],
    primary: [0.7228, 0.1489, 283.3],
    "primary-foreground": [0.2042, 0.0939, 277.5],
    secondary: [0.2716, 0.0129, 285.5],
    muted: [0.2334, 0.0115, 285.5],
    "muted-foreground": [0.7249, 0.0173, 282.2],
    destructive: [0.7945, 0.1181, 23.8],
    "destructive-foreground": [0.2404, 0.0727, 25.5],
    border: [0.2883, 0.0145, 285.5],
  },
} as const;

const hex = (mode: "light" | "dark") =>
  mapValues(palette[mode], ([l, c, h]) =>
    formatHex(oklch({ mode: "oklch", l, c, h })),
  );

/** Tailwind colours, written inline: every client shows these. */
export const colors = hex(ThemeMode.LIGHT);

/**
 * Text sizes. Arabic is one step larger: its letters read smaller at the same
 * size. They are in the theme and not in a React context because the web app
 * loads the templates in server components, which have none.
 */
export const typography = {
  ltr: {
    fontSize: {
      sm: ["13px", "20px"],
      md: ["14px", "20px"],
      base: ["15px", "24px"],
      "2xl": ["22px", "28px"],
    },
    fontWeight: { heading: "600" },
  },
  rtl: {
    fontSize: {
      sm: ["14px", "24px"],
      md: ["15px", "24px"],
      base: ["16px", "28px"],
      "2xl": ["22px", "34px"],
    },
    fontWeight: { heading: "700" },
  },
} satisfies Record<"ltr" | "rtl", Typography>;

const dark = hex(ThemeMode.DARK);

/**
 * Fonts the reader's device already has: mail clients block web fonts. Segoe
 * UI comes first because Outlook gives up on a list whose first font it lacks.
 */
export const FONTS =
  '"Segoe UI",-apple-system,BlinkMacSystemFont,Tahoma,Arial,sans-serif';

/** The font for clients that forget it inside tables, and phone padding. */
export const baseStyles = `*{font-family:${FONTS}}
@media (max-width:480px){.e-pad{padding-left:24px!important;padding-right:24px!important}}`;

type Paint = "background-color" | "border-color" | "color";

/** What each `e-*` class turns into in a dark inbox. */
const DARK: Record<string, Partial<Record<Paint, string>>> = {
  "e-page": { "background-color": dark.background },
  "e-card": {
    "background-color": dark.card,
    "border-color": dark.border,
    color: dark["card-foreground"],
  },
  "e-ink": { color: dark["card-foreground"] },
  "e-muted": { color: dark["muted-foreground"] },
  "e-box": {
    "background-color": dark.secondary,
    color: dark["card-foreground"],
  },
  "e-rule": { "border-color": dark.border },
  "e-button": {
    "background-color": dark.primary,
    color: dark["primary-foreground"],
  },
  "e-button-danger": {
    "background-color": dark.destructive,
    color: dark["destructive-foreground"],
  },
};

/** `!important` beats the inline light colours. */
const rules = (scope: string, paints: readonly Paint[]) =>
  Object.entries(DARK)
    .map(([name, values]) => {
      const css = paints.flatMap((paint) =>
        values[paint] ? `${paint}:${values[paint]}!important` : [],
      );
      return css.length > 0 ? `${scope}.${name}{${css.join(";")}}` : "";
    })
    .join("");

/**
 * Dark colours for clients that follow `prefers-color-scheme` (Apple Mail),
 * and again for Outlook on the web and on phones, which marks what it repaints
 * with `data-ogsc` (text) and `data-ogsb` (backgrounds). The logo is a PNG on
 * its own paper tile, so it needs no rule.
 */
export const darkStyles = [
  `@media (prefers-color-scheme:dark){${rules("", ["background-color", "border-color", "color"])}}`,
  rules("[data-ogsc] ", ["color"]),
  rules("[data-ogsb] ", ["background-color", "border-color"]),
].join("\n");
