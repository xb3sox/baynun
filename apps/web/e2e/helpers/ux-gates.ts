import { expect, type Page, type TestInfo } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { MatrixRoute } from "../routes";

/**
 * UX gates (#357) that run beside `checkRoute`: reflow at 320 px and 200 %
 * zoom, no motion under `prefers-reduced-motion`, and token drift against a
 * committed per-route baseline. See docs/QUALITY_GATES.md §3.5.
 */

/**
 * Reflow and motion passes: 320 CSS px (WCAG 1.4.10), a 1280 x 900 window at
 * 200 % zoom, which lays out as 640 x 450 CSS px (WCAG 1.4.4), and desktop,
 * where the scroll-driven scenes play. Every pass runs with motion reduced.
 */
export const UX_VIEWPORTS = [
  { name: "320", width: 320, height: 640, reflow: true, motion: true },
  { name: "zoom200", width: 640, height: 450, reflow: true, motion: false },
  { name: "1440", width: 1440, height: 900, reflow: false, motion: true },
] as const;

/**
 * Waits for client-loaded data (skeletons and charts render other colours and
 * widths), hydration and two frames. A page that keeps polling never goes
 * idle, so the idle wait is capped.
 */
const settle = async (page: Page) => {
  await page
    .waitForLoadState("networkidle", { timeout: 5_000 })
    .catch(() => undefined);
  // Hydrated: ThemeProvider sets the radius token on the root after mount,
  // and the corners follow it. Read before that, a corner can still hold the
  // stylesheet's default while the token already holds the theme's.
  await page
    .waitForFunction(
      () => document.documentElement.style.getPropertyValue("--radius"),
      undefined,
      { timeout: 10_000 },
    )
    .catch(() => undefined);
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
};

/**
 * No horizontal scroll, and no visible text cut off at the viewport's
 * inline edges (content hidden by `overflow-x: clip` on the page). Text in a
 * strip the user can scroll sideways (tabs, filters), or truncated inside a
 * box that fits the viewport, does not count.
 */
export const checkReflow = async (page: Page, label: string) => {
  await settle(page);
  const { scrollWidth, clientWidth, clipped } = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const clipped = new Set<string>();
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    const range = document.createRange();
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const element = node.parentElement;
      if (!element || !(node.textContent ?? "").trim()) continue;
      // Off-canvas on purpose: closed sheets, carousels, skip links.
      if (
        element.closest(
          "[aria-hidden=true],[inert],[hidden],.sr-only,[data-slot=carousel-content]",
        )
      ) {
        continue;
      }
      const style = getComputedStyle(element);
      if (style.visibility !== "visible" || style.position === "fixed") {
        continue;
      }
      // Not cut off by the viewport: in a strip the user can scroll sideways
      // (tabs, filters), or clipped on purpose (`truncate`) by a box that
      // itself fits the viewport.
      let container: Element | null = element;
      while (container && container !== document.body) {
        const overflow = getComputedStyle(container).overflowX;
        const box = container.getBoundingClientRect();
        if (
          overflow === "auto" ||
          overflow === "scroll" ||
          (overflow !== "visible" && box.left >= -1 && box.right <= width + 1)
        ) {
          break;
        }
        container = container.parentElement;
      }
      if (container && container !== document.body) continue;
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width === 0) continue;
        if (rect.right > width + 1 || rect.left < -1) {
          const tag = element.tagName.toLowerCase();
          const slot = element
            .closest("[data-slot]")
            ?.getAttribute("data-slot");
          clipped.add(
            `${tag}${slot ? ` in ${slot}` : ""}: "${(node.textContent ?? "").trim().slice(0, 30)}"`,
          );
          break;
        }
      }
    }
    return {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: width,
      clipped: [...clipped].slice(0, 10),
    };
  });
  expect
    .soft(scrollWidth, `${label}: horizontal scroll (${page.url()})`)
    .toBeLessThanOrEqual(clientWidth);
  expect.soft(clipped, `${label}: text outside the viewport`).toEqual([]);
};

/**
 * Animations that still move (transform, translate, scale, rotate) under
 * `prefers-reduced-motion: reduce`, after scrolling every scroll-triggered
 * scene into view once.
 */
export const findMovingAnimations = async (page: Page) => {
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 600) {
      window.scrollTo(0, y);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    window.scrollTo(0, 0);
  });
  return page.evaluate(() =>
    document
      .getAnimations()
      .filter((animation) => {
        const effect = animation.effect;
        if (!(effect instanceof KeyframeEffect)) return false;
        // Scroll-driven animations (`.reveal`) report a percentage
        // duration, not milliseconds: any non-zero one counts as motion.
        const raw = effect.getComputedTiming().duration ?? 0;
        const duration =
          typeof raw === "number" ? raw : Number.parseFloat(String(raw));
        const moves = Number.isNaN(duration) || duration > 1;
        const props = effect
          .getKeyframes()
          .flatMap((frame) => Object.keys(frame));
        return (
          moves &&
          props.some((prop) =>
            ["transform", "translate", "scale", "rotate"].includes(prop),
          )
        );
      })
      .map((animation) => {
        const target = (animation.effect as KeyframeEffect).target;
        return target instanceof Element
          ? `${target.tagName.toLowerCase()}.${[...target.classList].slice(0, 3).join(".")}`
          : "unknown";
      }),
  );
};

/** Reduced motion: no movement on the route. */
export const checkReducedMotion = async (page: Page, label: string) => {
  const moving = await findMovingAnimations(page);
  expect
    .soft(moving, `${label}: animations that move under reduced motion`)
    .toEqual([]);
};

/** Off-token style values one route renders. */
export interface RouteTokens {
  colors: string[];
  radii: string[];
  fontSizes: string[];
}

type TokenBaseline = Record<string, RouteTokens>;

/**
 * Computed colours, corner radii and font sizes of visible elements that no
 * CSS custom property (the design tokens) resolves to.
 */
export const collectOffTokenValues = async (
  page: Page,
): Promise<RouteTokens> => {
  await settle(page);
  return page.evaluate(() => {
    // Resolve every element's style so pending transitions start (a
    // `content-visibility: auto` section skips a page-wide flush), then
    // settle them, so a value is never read mid-flight.
    const elements = [...document.body.querySelectorAll("*")];
    for (const element of elements) {
      void getComputedStyle(element).borderTopLeftRadius;
    }
    for (const animation of document.getAnimations()) {
      try {
        animation.finish();
      } catch {
        // Infinite animations cannot finish; they do not change tokens.
      }
    }

    // Tokens on the root (`:root`, `.dark`), then any declared deeper. A
    // sheet still loading cannot be read, so the root's are read directly.
    const names = new Set<string>(
      [...getComputedStyle(document.documentElement)].filter((property) =>
        property.startsWith("--"),
      ),
    );
    const readRules = (rules: CSSRuleList) => {
      for (const rule of rules) {
        if (rule instanceof CSSStyleRule) {
          for (const property of rule.style) {
            if (property.startsWith("--")) names.add(property);
          }
        }
        if ("cssRules" in rule) readRules((rule as CSSGroupingRule).cssRules);
      }
    };
    for (const sheet of document.styleSheets) {
      try {
        readRules(sheet.cssRules);
      } catch {
        // Cross-origin or still loading: the root's tokens are read above.
      }
    }

    // Resolve every token in place, so theme (`.dark`) values apply.
    const probe = document.createElement("div");
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    document.body.append(probe);
    const tokenColors = new Set<string>();
    const tokenRadii = new Set<string>();
    const tokenFontSizes = new Set<string>();
    const probeStyle = getComputedStyle(probe);
    for (const name of names) {
      probe.style.color = `var(${name})`;
      probe.style.borderTopLeftRadius = `var(${name})`;
      probe.style.fontSize = `var(${name})`;
      tokenColors.add(probeStyle.color);
      tokenRadii.add(probeStyle.borderTopLeftRadius);
      tokenFontSizes.add(probeStyle.fontSize);
    }
    probe.remove();

    const colors = new Set<string>();
    const radii = new Set<string>();
    const fontSizes = new Set<string>();
    const addColor = (color: string) => {
      const isTransparent =
        color === "transparent" ||
        /^rgba\(.*,\s*0\)$/.test(color) ||
        /\/\s*0\)$/.test(color);
      if (!isTransparent && !tokenColors.has(color)) colors.add(color);
    };
    const sides = ["Top", "Right", "Bottom", "Left"] as const;
    const corners = [
      "borderTopLeftRadius",
      "borderTopRightRadius",
      "borderBottomLeftRadius",
      "borderBottomRightRadius",
    ] as const;

    for (const element of elements) {
      if (element.closest("svg,[aria-hidden=true],script,style")) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const style = getComputedStyle(element);
      if (style.visibility !== "visible" || style.opacity === "0") continue;

      const hasText = [...element.childNodes].some(
        (node) =>
          node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim(),
      );
      if (hasText) {
        addColor(style.color);
        if (!tokenFontSizes.has(style.fontSize)) fontSizes.add(style.fontSize);
      }
      addColor(style.backgroundColor);
      for (const side of sides) {
        if (Number.parseFloat(style[`border${side}Width`]) > 0) {
          addColor(style[`border${side}Color`]);
        }
      }
      for (const corner of corners) {
        const radius = style[corner];
        // Square, pill (`rounded-full`) and circle corners are not tokens.
        if (
          radius === "0px" ||
          radius.endsWith("%") ||
          Number.parseFloat(radius) >= 9999 ||
          tokenRadii.has(radius)
        ) {
          continue;
        }
        radii.add(radius);
      }
    }

    return {
      colors: [...colors].sort(),
      radii: [...radii].sort(),
      fontSizes: [...fontSizes].sort(),
    };
  });
};

const baselineDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../token-baselines",
);

/**
 * Token drift against today's per-route baseline: a value a route did not
 * render when the baseline was recorded fails the route. Chromium only, as
 * computed values serialise differently per engine. Record with
 * `E2E_UPDATE_TOKENS=1` (adds to the file; delete it to start over); a
 * baseline changes only in an owner-approved PR.
 */
export const tokenBaseline = (testInfo: TestInfo, name: string) => {
  const isEnabled = testInfo.project.name.startsWith("chrome");
  const isUpdating = process.env.E2E_UPDATE_TOKENS === "1";
  const file = path.join(baselineDir, `${name}.json`);
  const baseline: TokenBaseline = existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as TokenBaseline)
    : {};
  const recorded: TokenBaseline = {};

  return {
    check: async (page: Page, route: MatrixRoute, label: string) => {
      if (!isEnabled) return;
      const tokens = await collectOffTokenValues(page);
      if (isUpdating) {
        // Union with what is recorded: a section that loads late is in one
        // run and not the next, and only a new value should fail.
        const known = baseline[route.name];
        const merge = (key: keyof RouteTokens) =>
          [...new Set([...(known?.[key] ?? []), ...tokens[key]])].sort();
        recorded[route.name] = {
          colors: merge("colors"),
          radii: merge("radii"),
          fontSizes: merge("fontSizes"),
        };
        return;
      }
      const known = baseline[route.name];
      expect
        .soft(known, `${label}: token baseline (run with E2E_UPDATE_TOKENS=1)`)
        .toBeDefined();
      if (!known) return;
      const drift = (["colors", "radii", "fontSizes"] as const).flatMap((key) =>
        tokens[key]
          .filter((value) => !known[key].includes(value))
          .map((value) => `${key}: ${value}`),
      );
      expect
        .soft(drift, `${label}: off-token values (${page.url()})`)
        .toEqual([]);
    },
    save: () => {
      if (!isEnabled || !isUpdating) return;
      mkdirSync(baselineDir, { recursive: true });
      writeFileSync(file, `${JSON.stringify(recorded, null, 2)}\n`);
    },
  };
};
