import { describe, expect, it } from "vitest";

import { ThemeMode, themes } from "@workspace/ui";

/**
 * WCAG 1.4.11 (#946): `input` draws the only edge of fields, checkboxes,
 * radios, selects and switch tracks, so it needs 3:1 against every surface
 * a control sits on, in both themes. `border` is a decorative hairline
 * (DESIGN.md "Contrast") and is not checked here.
 */
const CONTROL_SURFACES = [
  "background",
  "card",
  "popover",
  "muted",
  "secondary",
  "accent",
  "sidebar",
  "sidebar-accent",
] as const;

type Oklch = readonly number[];

/** OKLCH -> 8-bit sRGB, gamut-clipped as the browser renders it. */
const toSrgb8 = ([l = 0, c = 0, h = 0]: Oklch) => {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
  return linear.map((v) => {
    const clipped = Math.min(1, Math.max(0, v));
    const gamma =
      clipped <= 0.0031308
        ? 12.92 * clipped
        : 1.055 * clipped ** (1 / 2.4) - 0.055;
    return Math.round(gamma * 255);
  });
};

const luminance = (color: Oklch) => {
  const [r = 0, g = 0, b = 0] = toSrgb8(color).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (x: Oklch, y: Oklch) => {
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
};

const cases = Object.entries(themes).flatMap(([name, theme]) =>
  [ThemeMode.LIGHT, ThemeMode.DARK].flatMap((mode) =>
    CONTROL_SURFACES.map((surface) => ({ name, mode, surface, theme })),
  ),
);

describe("control boundary contrast", () => {
  it("matches the ratios DESIGN.md lists", () => {
    const { light } = themes.baynun;
    expect(contrast(light.foreground, light.background)).toBeCloseTo(16.89, 1);
    expect(contrast(light.primary, light.background)).toBeCloseTo(11.02, 1);
  });

  it.each(cases)(
    "$name $mode: input on $surface is at least 3:1",
    ({ mode, surface, theme }) => {
      const colors = theme[mode];
      const ratio = contrast(colors.input, colors[surface]);
      expect(ratio).toBeGreaterThanOrEqual(3);
    },
  );
});
