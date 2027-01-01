export type Theme = "light" | "dark" | "auto";

const isTheme = (value: unknown): value is Theme =>
  value === "light" || value === "dark" || value === "auto";

/** The first valid choice (embed code, then saved appearance), else light. */
export const toTheme = (...choices: unknown[]): Theme =>
  choices.find(isTheme) ?? "light";

const LIGHT_TEXT = "#ffffff";
const DARK_TEXT = "#141416";

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const c = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return c <= 0.039_28 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** WCAG 2 contrast ratio of two `#rrggbb` colours. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
}

export const isHexColor = (value: unknown): value is string =>
  typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);

/** Text colour for a customer brand colour: whichever of white or ink reads better. */
export const textOn = (brand: string): string =>
  contrastRatio(brand, LIGHT_TEXT) >= contrastRatio(brand, DARK_TEXT)
    ? LIGHT_TEXT
    : DARK_TEXT;

/**
 * A customer's brand colour as a fill with text on it. Where white or ink
 * reads on it (WCAG AA, 4.5:1) it stays exactly as chosen. A few mid-tones
 * carry neither: those get 6% darker, which is enough for all of them.
 */
export const brandFill = (brand: string): string =>
  contrastRatio(brand, textOn(brand)) >= 4.5
    ? brand
    : `#${[1, 3, 5]
        .map((at) =>
          Math.round(Number.parseInt(brand.slice(at, at + 2), 16) * 0.94)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")}`;
