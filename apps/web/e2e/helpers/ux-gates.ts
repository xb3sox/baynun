import { expect, type Page, type TestInfo } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

import type { MatrixRoute } from "../routes";

declare global {
  interface Window {
    /** Moving animations started on this document, from `recordMotion`. */
    __uxMotion?: string[];
  }
}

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
 * box narrower than the viewport, does not count.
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
      // (tabs, filters), or clipped on purpose (`truncate`) by a box narrower
      // than the viewport. A full-width clipping box (a hero, `body`) is the
      // viewport edge itself, so it does not excuse the text.
      let container: Element | null = element;
      let isExcused = false;
      while (container) {
        const overflow = getComputedStyle(container).overflowX;
        const box = container.getBoundingClientRect();
        if (
          overflow === "auto" ||
          overflow === "scroll" ||
          (overflow !== "visible" &&
            box.width < width - 1 &&
            box.left >= -1 &&
            box.right <= width + 1)
        ) {
          isExcused = true;
          break;
        }
        container = container.parentElement;
      }
      if (isExcused) continue;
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
 * Init script: records every animation that moves (transform, translate,
 * scale, rotate) as it starts (CSS animations, CSS transitions and
 * `Element.animate`), so a short entrance that has already ended by the
 * time the page is checked still counts. Add before the first navigation.
 */
export const recordMotion = () => {
  const moved: string[] = [];
  window.__uxMotion = moved;
  const MOVING = new Set(["transform", "translate", "scale", "rotate"]);
  const note = (animation: Animation) => {
    const effect = animation.effect;
    if (!(effect instanceof KeyframeEffect)) return;
    // Scroll-driven animations report a percentage duration: any non-zero
    // one counts as motion.
    const raw = effect.getComputedTiming().duration ?? 0;
    const duration =
      typeof raw === "number" ? raw : Number.parseFloat(String(raw));
    if (!Number.isNaN(duration) && duration <= 1) return;
    const props = effect.getKeyframes().flatMap((frame) => Object.keys(frame));
    if (props.some((prop) => MOVING.has(prop))) {
      const target = effect.target;
      moved.push(
        target instanceof Element
          ? `${target.tagName.toLowerCase()}.${[...target.classList].slice(0, 3).join(".")}`
          : "unknown",
      );
    }
  };
  const onStart = (event: Event) => {
    if (event.target instanceof Element) {
      for (const animation of event.target.getAnimations()) note(animation);
    }
  };
  document.addEventListener("animationstart", onStart, true);
  document.addEventListener("transitionstart", onStart, true);
  // oxlint-disable-next-line typescript/unbound-method -- called with Reflect.apply
  const { animate } = Element.prototype;
  Element.prototype.animate = function (
    this: Element,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions,
  ) {
    const animation = Reflect.apply(animate, this, [keyframes, options]);
    if (animation instanceof Animation) note(animation);
    return animation;
  };
};

/**
 * Animations that move under `prefers-reduced-motion: reduce`: those
 * `recordMotion` saw start and those still running, after scrolling every
 * scroll-triggered scene into view once (the window and any inner scroller,
 * as the dashboard scrolls its main column).
 */
export const findMovingAnimations = async (page: Page) => {
  await page.evaluate(async () => {
    const scrollers = [
      document.scrollingElement ?? document.documentElement,
      ...[...document.body.querySelectorAll("*")].filter((element) => {
        const overflow = getComputedStyle(element).overflowY;
        return (
          (overflow === "auto" || overflow === "scroll") &&
          element.clientHeight > 200 &&
          element.scrollHeight > element.clientHeight + 50
        );
      }),
    ];
    for (const scroller of scrollers) {
      for (let y = 0; y < scroller.scrollHeight; y += 600) {
        scroller.scrollTop = y;
        // oxlint-disable-next-line no-await-in-loop -- one scene at a time
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      scroller.scrollTop = 0;
    }
  });
  return page.evaluate(() => {
    const MOVING = new Set(["transform", "translate", "scale", "rotate"]);
    const running = document.getAnimations().flatMap((animation) => {
      const effect = animation.effect;
      if (!(effect instanceof KeyframeEffect)) return [];
      const raw = effect.getComputedTiming().duration ?? 0;
      const duration =
        typeof raw === "number" ? raw : Number.parseFloat(String(raw));
      const moves = Number.isNaN(duration) || duration > 1;
      const props = effect
        .getKeyframes()
        .flatMap((frame) => Object.keys(frame));
      if (!moves || !props.some((prop) => MOVING.has(prop))) return [];
      const target = effect.target;
      return [
        target instanceof Element
          ? `${target.tagName.toLowerCase()}.${[...target.classList].slice(0, 3).join(".")}`
          : "unknown",
      ];
    });
    return [...new Set([...(window.__uxMotion ?? []), ...running])];
  });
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

const tokenBaselineSchema = z.record(
  z.string(),
  z.object({
    colors: z.array(z.string()),
    radii: z.array(z.string()),
    fontSizes: z.array(z.string()),
  }),
);

type TokenBaseline = z.infer<typeof tokenBaselineSchema>;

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
        if (rule instanceof CSSGroupingRule || rule instanceof CSSStyleRule) {
          readRules(rule.cssRules);
        }
      }
    };
    for (const sheet of document.styleSheets) {
      try {
        readRules(sheet.cssRules);
      } catch {
        // Cross-origin or still loading: the root's tokens are read above.
      }
    }

    // Resolve every token in place, so theme (`.dark`) values apply. A token
    // of the wrong type is invalid there: the probe then inherits the
    // wrapper's sentinel (colour, font size) or falls back to 0px (radius),
    // which are skipped. Radii come from `--radius*` and font sizes from
    // `--text-*`, so a spacing or width token does not pass as either.
    const SENTINEL_COLOR = "rgb(1, 2, 3)";
    const SENTINEL_SIZE = "3.21px";
    const wrapper = document.createElement("div");
    wrapper.style.position = "absolute";
    wrapper.style.visibility = "hidden";
    wrapper.style.color = SENTINEL_COLOR;
    wrapper.style.fontSize = SENTINEL_SIZE;
    const probe = document.createElement("div");
    wrapper.append(probe);
    document.body.append(wrapper);
    const tokenColors = new Set<string>();
    const tokenRadii = new Set<string>();
    const tokenFontSizes = new Set<string>();
    const probeStyle = getComputedStyle(probe);
    for (const name of names) {
      probe.style.color = `var(${name})`;
      if (probeStyle.color !== SENTINEL_COLOR)
        tokenColors.add(probeStyle.color);
      if (name.startsWith("--radius")) {
        probe.style.borderTopLeftRadius = `var(${name})`;
        tokenRadii.add(probeStyle.borderTopLeftRadius);
      }
      if (name.startsWith("--text-")) {
        probe.style.fontSize = `var(${name})`;
        if (probeStyle.fontSize !== SENTINEL_SIZE) {
          tokenFontSizes.add(probeStyle.fontSize);
        }
      }
    }
    wrapper.remove();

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
 * Mixed colours differ in the last digits from one machine to the next
 * (0.00387152, 0.00387156): four decimals are far finer than the eye.
 */
const roundColor = (color: string) =>
  color.replace(/\d+\.\d{5,}/g, (digits) => Number(digits).toFixed(4));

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
    ? tokenBaselineSchema.parse(JSON.parse(readFileSync(file, "utf8")))
    : {};
  // Routes this run does not reach keep their entries.
  const recorded: TokenBaseline = { ...baseline };

  return {
    check: async (page: Page, route: MatrixRoute, label: string) => {
      if (!isEnabled) return;
      const found = await collectOffTokenValues(page);
      const tokens = {
        ...found,
        colors: [...new Set(found.colors.map(roundColor))],
      };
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
