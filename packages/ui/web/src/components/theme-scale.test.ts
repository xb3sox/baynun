import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { THEME_RADIUS_VALUES, ThemeRadius } from "@workspace/ui";

const styles = new URL("../../../shared/src/styles/", import.meta.url);
const globalsCss = readFileSync(new URL("globals.css", styles), "utf8");
const brandCss = readFileSync(new URL("themes/brand.css", styles), "utf8");

/** The first value a stylesheet gives a custom property. */
const token = (css: string, name: string) =>
  new RegExp(`\\s--${name}:\\s*([^;]+);`).exec(css)?.[1];

/** BRAND.md §4.2 and §4.3: sizes, line heights, weights and corners. */
describe("type scale", () => {
  it.each(["xs", "2xs", "3xs"])("text-%s is 13 px, the smallest text", (s) => {
    expect(token(globalsCss, `text-${s}`)).toBe("0.8125rem");
  });

  it.each([
    ["text-h1", "4.75rem"],
    ["text-h1-phone", "clamp(2rem, 9.7vw, 2.75rem)"],
    ["text-h2", "3.25rem"],
    ["text-h2-phone", "2.125rem"],
    ["leading-h1", "1.1"],
    ["leading-text", "1.5"],
    ["heading-weight", "600"],
  ])("--%s is %s", (name, value) => {
    expect(token(brandCss, name)).toBe(value);
  });

  it("gives Arabic headings weight 700 and open lines", () => {
    const arabic = /\[lang="ar"\] \{([^}]*)\}/.exec(brandCss)?.[1] ?? "";
    expect(token(arabic, "heading-weight")).toBe("700");
    expect(token(arabic, "leading-text")).toBe("1.65");
    expect(token(arabic, "text-sm")).toBe("0.9375rem");
    expect(token(arabic, "leading-h1")).toBe("1.42");
    expect(token(arabic, "leading-h1-phone")).toBe("1.22");
    expect(token(arabic, "leading-h2")).toBe("1.32");
  });
});

/** What `@theme inline` holds is written into the classes, never on :root. */
describe("theme blocks", () => {
  const block = (head: string) =>
    globalsCss.split(`${head} {`)[1]?.split("\n}")[0] ?? "";
  const [inline, plain] = [block("@theme inline"), block("\n@theme")];

  it.each(["xs", "2xs", "3xs"])("emits --text-%s on :root", (size) => {
    // The token-drift gate reads the scale from the page (e2e/ux-gates.ts).
    expect(token(plain, `text-${size}`)).toBe("0.8125rem");
    expect(token(inline, `text-${size}`)).toBeUndefined();
  });

  it.each(["sm", "bubble", "bubble-corner"])(
    "emits --radius-%s on :root",
    (corner) => {
      expect(token(plain, `radius-${corner}`)).toBeDefined();
      expect(token(inline, `radius-${corner}`)).toBeUndefined();
    },
  );

  it("mixes the hover colour where it is used, so a brand colour counts", () => {
    // Hosted chat sets --primary on its own element, below :root.
    expect(token(inline, "color-primary-hover")).toMatch(
      /^color-mix\([\s\S]*var\(--primary\)\s*\)$/,
    );
    expect(brandCss).not.toContain("--primary-hover");
  });
});

it("keeps the message size below the utilities, so text-sm wins on a bubble", () => {
  expect(globalsCss).toMatch(/@layer components \{\s*\.type-message \{/);
  expect(globalsCss).not.toContain("@utility type-message");
});

describe("corners", () => {
  it("are 8 px by default, also after the theme provider mounts", () => {
    expect(token(globalsCss, "radius")).toBe("0.5rem");
    expect(THEME_RADIUS_VALUES[ThemeRadius.MEDIUM]).toBe("0.5rem");
  });

  it.each([
    ["md", "0.5rem"],
    ["lg", "0.625rem"],
    ["xl", "0.875rem"],
    ["2xl", "1.125rem"],
    ["3xl", "1.5rem"],
    ["4xl", "2rem"],
  ])("rounded-%s is %s: bigger surfaces, bigger corners", (size, value) => {
    expect(token(globalsCss, `radius-${size}`)).toBe(value);
  });

  it("are 4 px on menu items and 16 / 4 px on chat bubbles", () => {
    expect(token(globalsCss, "radius-sm")).toBe("min(var(--radius), 4px)");
    expect(token(globalsCss, "radius-bubble")).toBe("16px");
    expect(token(globalsCss, "radius-bubble-corner")).toBe("4px");
  });
});
