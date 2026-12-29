import { readFileSync } from "node:fs";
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

type Rgb = readonly number[];

const luminance8 = (rgb: Rgb) => {
  const [r = 0, g = 0, b = 0] = rgb.map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast8 = (x: Rgb, y: Rgb) => {
  const [hi, lo] = [luminance8(x), luminance8(y)].sort((p, q) => q - p);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
};

const contrast = (x: Oklch, y: Oklch) => contrast8(toSrgb8(x), toSrgb8(y));

const fromHex = (hex: string): Rgb =>
  [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

const toHex = (rgb: Rgb) =>
  `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

const brandCss = readFileSync(
  new URL("../../../shared/src/styles/themes/brand.css", import.meta.url),
  "utf8",
);

const globalsCss = readFileSync(
  new URL("../../../shared/src/styles/globals.css", import.meta.url),
  "utf8",
);

/** The colour a `color-mix(in srgb, A n%, B)` token draws; A may be a
    `var(--x, #fallback)`, which draws its fallback in our own themes. */
const mixedToken = (token: string, mode: keyof typeof themes.baynun) => {
  const [, top = "", share = "", bottom = ""] =
    new RegExp(
      String.raw`--(?:color-)?${token}:\s*color-mix\(\s*in srgb,\s*(?:var\(--[\w-]+, (?=#))?([^\s)]+\)?) (\d+)%,\s*([^\s]+)\s*\)`,
    ).exec(`${brandCss}${globalsCss}`) ?? [];
  const color = (value: string): Rgb => {
    if (value.startsWith("#")) {
      return fromHex(value.slice(0, 7));
    }
    const name = value.replace(/^var\(--|\)$/g, "");
    const colors: Record<string, Oklch | undefined> = {
      ...themes.baynun[mode],
    };
    return toSrgb8(colors[name] ?? []);
  };
  const [over, under] = [color(top), color(bottom)];
  const weight = Number(share) / 100;
  return over.map((v, i) =>
    Math.round(v * weight + (under[i] ?? 0) * (1 - weight)),
  );
};

const cases = Object.entries(themes).flatMap(([name, theme]) =>
  [ThemeMode.LIGHT, ThemeMode.DARK].flatMap((mode) =>
    CONTROL_SURFACES.map((surface) => ({ name, mode, surface, theme })),
  ),
);

describe("control boundary contrast", () => {
  it("matches the ratios BRAND.md lists", () => {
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

/** The mixed tokens and the pairs BRAND.md §4.1 and §4.5 list. */
describe("mixed token contrast", () => {
  it.each([
    ["warning-tint", ThemeMode.LIGHT, "#ece6db"],
    ["warning-tint", ThemeMode.DARK, "#29241f"],
    ["panel-edge", ThemeMode.LIGHT, "#b3afa7"],
    ["panel-edge", ThemeMode.DARK, "#515157"],
    ["primary-hover", ThemeMode.LIGHT, "#3f3c92"],
    ["primary-hover", ThemeMode.DARK, "#abaafe"],
  ] as const)("%s %s is %s", (token, mode, hex) => {
    expect(toHex(mixedToken(token, mode))).toBe(hex);
  });

  it.each([
    ["warning", "warning-tint", ThemeMode.LIGHT, 4.75],
    ["warning", "warning-tint", ThemeMode.DARK, 8.1],
    ["foreground", "warning-tint", ThemeMode.LIGHT, 14.81],
    ["foreground", "warning-tint", ThemeMode.DARK, 14.11],
    ["primary-foreground", "primary-hover", ThemeMode.LIGHT, 8.48],
    ["primary-foreground", "primary-hover", ThemeMode.DARK, 8.09],
  ] as const)("%s on %s %s is %s:1", (text, surface, mode, ratio) => {
    const measured = contrast8(
      toSrgb8(themes.baynun[mode][text]),
      mixedToken(surface, mode),
    );
    expect(measured).toBeGreaterThanOrEqual(4.5);
    expect(measured).toBeCloseTo(ratio, 1);
  });

  // Previews and times stay in soft ink on a waiting row.
  it.each([ThemeMode.LIGHT, ThemeMode.DARK] as const)(
    "%s: soft ink on the amber tint is at least 4.5:1",
    (mode) => {
      const softInk = toSrgb8(themes.baynun[mode]["muted-foreground"]);
      expect(
        contrast8(softInk, mixedToken("warning-tint", mode)),
      ).toBeGreaterThanOrEqual(4.5);
    },
  );
});
