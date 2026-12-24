import { expect, type Page, type TestInfo } from "@playwright/test";

import { localized } from "../constants";
import { pinTheme } from "./a11y";

import type { MatrixRoute, MatrixTheme } from "../routes";

/**
 * Visual regression (#357): pixel baselines for the key screens, Chrome only
 * (fonts and anti-aliasing differ per engine). Baselines live next to the
 * specs in `e2e/__screenshots__` and change only in an owner-approved PR.
 */
export const VISUAL_LOCALES = ["ar", "en"] as const;
export const VISUAL_THEMES: readonly MatrixTheme[] = ["light", "dark"];
export const VISUAL_VIEWPORTS = [
  { name: "390", width: 390, height: 844 },
  { name: "1440", width: 1440, height: 900 },
] as const;

/**
 * Capture-only CSS: hides the consent banner (and the space kept for it) and
 * dev overlays, and renders
 * `content-visibility: auto` sections, which a full-page capture would
 * otherwise leave blank with an estimated (run-to-run varying) height.
 */
const CAPTURE_STYLE = `
  * { content-visibility: visible !important; }
  [data-testid="consent-banner-root"],
  nextjs-portal, .tsqd-parent-container {
    display: none !important;
  }
  :root {
    --consent-chat-reserve: 0.75rem !important;
    --consent-page-reserve: 0rem !important;
  }
`;

/**
 * Values that change per run or per day (dates), masked in the capture.
 * `fixVolatileText` swaps their text after it painted, so a mask the size of
 * the new text can leave the old text's ink (Arabic glyph tails) outside it.
 * Put `data-volatile` on a fixed-size box around the value (a table or grid
 * cell), not on a shrink-to-fit inline element.
 */
const VOLATILE =
  "time, [data-volatile], .recharts-xAxis .recharts-cartesian-axis-ticks";

/**
 * Live streams (the inbox presence EventSource) hold a request open, so
 * `networkidle` never comes and the capture hangs until the test times out.
 * A 204 closes an EventSource without a reconnect, and presence is per-run
 * state the captures must not show anyway.
 */
const LIVE_STREAMS = "**/inbox/presence*";
const pagesWithoutStreams = new WeakSet<Page>();

/** Loading placeholders: no capture while one is on the page. */
const LOADING = '[data-slot="skeleton"], [aria-busy="true"]';

/** Skips the visual specs outside Chrome. */
export const chromeOnly = (testInfo: TestInfo) =>
  testInfo.project.name.startsWith("chrome");

interface VisualCheck {
  locale: string;
  theme: MatrixTheme;
  viewport: string;
  route: MatrixRoute;
  /** Per-run text (ids, slugs) replaced with a fixed word before capture. */
  runId?: string;
}

/** Opens a route and compares it with its baseline. */
export const expectScreen = async (
  page: Page,
  { locale, theme, viewport, route, runId }: VisualCheck,
) => {
  if (!pagesWithoutStreams.has(page)) {
    pagesWithoutStreams.add(page);
    await page.route(LIVE_STREAMS, (route) => route.fulfill({ status: 204 }));
  }
  await pinTheme(page, theme);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.goto(localized(route.path, locale));
  await page.waitForLoadState("networkidle");
  await loadOptionalFonts(page);
  if (route.ready) {
    await expect(page.locator(route.ready).first()).toBeVisible({
      timeout: 15_000,
    });
  }
  await page.addStyleTag({ content: CAPTURE_STYLE });
  await settle(page);
  if (runId) await normalizeRunId(page, runId);
  await fixVolatileText(page);
  // Baseline job only: the visible text per screen, so two passes that
  // differ show which text changed (pixels alone do not say).
  if (process.env.VISUAL_TEXT_LOG === "1") {
    const text = await page.evaluate(() =>
      document.body.innerText.replace(/\s+/g, " ").trim(),
    );
    console.log(
      `[visual-text] ${route.name}-${locale}-${theme}-${viewport}: ${text}`,
    );
  }

  await expect
    .soft(page)
    .toHaveScreenshot(`${route.name}-${locale}-${theme}-${viewport}.png`, {
      fullPage: true,
      mask: [page.locator(VOLATILE)],
    });
};

/**
 * Scrolls through the page so lazy sections mount, then waits for their
 * requests and fonts: the full-page height is stable from run to run.
 */
const settle = async (page: Page) => {
  await page.evaluate(async () => {
    // Lazy images below the fold can still be decoding at capture time.
    for (const image of document.querySelectorAll<HTMLImageElement>(
      'img[loading="lazy"]',
    ))
      image.loading = "eager";
    const step = window.innerHeight;
    for (let y = 0; y < document.body.scrollHeight; y += step) {
      window.scrollTo(0, y);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    window.scrollTo(0, 0);
  });
  await page.waitForLoadState("networkidle");
  await page.evaluate(async () => {
    await document.fonts.ready;
    // Every image loaded and decoded, so none paints after the capture.
    await Promise.all(
      Array.from(document.images, (image) =>
        image.complete
          ? image.decode().catch(() => undefined)
          : new Promise((resolve) => {
              image.addEventListener("load", resolve, { once: true });
              image.addEventListener("error", resolve, { once: true });
            }),
      ),
    );
  });
  // Data still loading (a production build gets here before the queries).
  await expect(page.locator(LOADING)).toHaveCount(0, { timeout: 15_000 });
  // Streamed sections can still grow the page.
  let height = -1;
  await expect
    .poll(async () => {
      const previous = height;
      height = await page.evaluate(() => document.body.scrollHeight);
      return height === previous;
    })
    .toBe(true);
};

/** Replaces a run's random id in text and fields so captures match. */
/**
 * The display font is `display: optional`: when it misses the first paint,
 * the page keeps the fallback, and which one a capture gets varies by run.
 * Each optional face is added again with `display: block` and loaded, so
 * every capture uses the real font.
 */
const loadOptionalFonts = (page: Page) =>
  page.evaluate(async () => {
    const loads: Promise<FontFace>[] = [];
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      for (const rule of Array.from(rules)) {
        if (!(rule instanceof CSSFontFaceRule)) continue;
        const { style } = rule;
        if (style.getPropertyValue("font-display") !== "optional") continue;
        const face = new FontFace(
          style.getPropertyValue("font-family").replace(/["']/g, ""),
          // `src` URLs are relative to the stylesheet, not the page.
          style
            .getPropertyValue("src")
            .replace(
              /url\((["']?)([^"')]+)\1\)/g,
              (_, _quote: string, url: string) =>
                `url("${new URL(url, sheet.href ?? document.baseURI).href}")`,
            ),
          {
            weight: style.getPropertyValue("font-weight") || "normal",
            style: style.getPropertyValue("font-style") || "normal",
            unicodeRange:
              style.getPropertyValue("unicode-range") || "U+0-10FFFF",
            display: "block",
          },
        );
        document.fonts.add(face);
        loads.push(face.load());
      }
    }
    await Promise.all(loads);
  });

/**
 * A mask hides a volatile value but keeps its size, and "7:05" or "now" is
 * not as wide as "11:58" or "1 minute ago": a fixed text keeps every mask
 * the same size from run to run. Then two frames, so it is painted.
 */
const fixVolatileText = (page: Page) =>
  page.evaluate(async (selector) => {
    for (const element of document.querySelectorAll(selector)) {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const nodes: Node[] = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      for (const node of nodes) {
        if (node.textContent?.trim()) node.textContent = "0000";
      }
    }
    await document.fonts.ready;
    for (let frame = 0; frame < 2; frame++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  }, VOLATILE);

const normalizeRunId = (page: Page, runId: string) =>
  page.evaluate((id) => {
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.textContent?.includes(id)) {
        node.textContent = node.textContent.replaceAll(id, "visual");
      }
    }
    for (const field of document.querySelectorAll<
      HTMLInputElement | HTMLTextAreaElement
    >("input, textarea")) {
      if (field.value.includes(id))
        field.value = field.value.replaceAll(id, "visual");
    }
  }, runId);
