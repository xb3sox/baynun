import { AxeBuilder } from "@axe-core/playwright";
import { expect, type Page, type TestInfo } from "@playwright/test";

import { localized } from "../constants";

import type { MatrixRoute, MatrixTheme } from "../routes";
import type { tokenBaseline } from "./ux-gates";

/** WCAG 2.0/2.1/2.2 A and AA rules. */
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** next-themes reads its choice from this localStorage key. */
const THEME_STORAGE_KEY = "theme";

/** Pins the theme for every document the page loads. */
export const pinTheme = async (page: Page, theme: MatrixTheme) => {
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, value),
    [THEME_STORAGE_KEY, theme] as const,
  );
};

/**
 * Latin words an Arabic page may show (#357): the brand, file formats,
 * key names and other terms that stay in Latin in Arabic UI.
 */
const ARABIC_LATIN_ALLOWED = [
  "Baynun",
  "WhatsApp",
  "Ctrl",
  "PDF",
  "CSV",
  "JSON",
  "API",
  "MCP",
  "URL",
  "UTC",
  "English",
  // Platforms, apps and protocols named in setup and security help.
  "HTML",
  "body",
  "WordPress",
  "Shopify",
  "Webflow",
  // Automation platforms named in the Zapier guide (#495).
  "Zapier",
  "Make",
  "Meta",
  "Webhook",
  "PIN",
  "TOTP",
  "Google",
  // Knowledge connectors (#513).
  "Notion",
  "Drive",
  "Authenticator",
  "Okta",
  "Verify",
];

interface RouteCheck {
  locale: string;
  dir: string;
  theme: MatrixTheme;
  viewport: string;
  route: MatrixRoute;
  /**
   * Fail on Latin UI text in Arabic (#357). On for the public routes; the
   * dashboard joins once its user data is isolated in `<bdi>`.
   */
  checkLatin?: boolean;
  /** Token drift baseline of this test (#357), from `tokenBaseline`. */
  tokens?: ReturnType<typeof tokenBaseline>;
}

/**
 * Visible Latin words on the page, outside code, inputs, `<bdi>`, `dir="ltr"`,
 * `translate="no"` and Unicode isolates (user data, emails, numbers).
 */
const findLatinText = (page: Page) =>
  page.evaluate(() => {
    const SKIP =
      "script,style,code,pre,kbd,samp,bdi,[dir=ltr],[dir=auto],[translate=no],input,textarea,select,svg,[aria-hidden=true]";
    const found = new Set<string>();
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    while (walker.nextNode()) {
      const element = walker.currentNode.parentElement;
      if (!element || element.closest(SKIP)) continue;
      if (element.getClientRects().length === 0) continue;
      const text = (walker.currentNode.textContent ?? "")
        // First-strong isolates wrap interpolated user data.
        .replace(/\u2068[^\u2069]*\u2069/g, " ")
        .replace(
          /\S+@\S+|https?:\/\/\S*|[\w*-]+(?:\.[\w-]+)+|localhost(?::\d+)?/g,
          " ",
        );
      for (const match of text.matchAll(/[A-Za-z][A-Za-z'’-]{2,}/g)) {
        found.add(match[0]);
      }
    }
    return [...found];
  });

/** Opens a route in a locale and waits for its content and fonts. */
export const openRoute = async (
  page: Page,
  route: MatrixRoute,
  locale: string,
  label: string,
) => {
  await page.goto(localized(route.path, locale));
  await page.waitForLoadState("load");
  if (route.ready) {
    await expect
      .soft(page.locator(route.ready).first(), `${label}: content`)
      .toBeVisible({ timeout: 15_000 });
  }
  await page.evaluate(() => document.fonts.ready);
};

/**
 * Opens one route of the matrix and checks it without stopping the test
 * (soft assertions, so one run reports every failing route): locale and
 * direction, theme, no horizontal overflow, no axe violations, Latin text
 * in Arabic and token drift. Attaches a full-page
 * screenshot to the report, which CI uploads as an artifact.
 */
export const checkRoute = async (
  page: Page,
  testInfo: TestInfo,
  {
    locale,
    dir,
    theme,
    viewport,
    route,
    checkLatin = false,
    tokens,
  }: RouteCheck,
) => {
  const label = `${locale}-${theme}-${viewport}-${route.name}`;
  await openRoute(page, route, locale, label);

  const html = page.locator("html");
  await expect.soft(html, `${label}: dir`).toHaveAttribute("dir", dir);
  await expect.soft(html, `${label}: lang`).toHaveAttribute("lang", locale);
  if (theme === "dark") {
    await expect.soft(html, `${label}: theme`).toHaveClass(/\bdark\b/);
  } else {
    await expect.soft(html, `${label}: theme`).not.toHaveClass(/\bdark\b/);
  }

  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect
    .soft(scrollWidth, `${label}: horizontal overflow (${page.url()})`)
    .toBeLessThanOrEqual(clientWidth);

  // WCAG 2.2 AA (#96): every violation fails the route, listed as
  // "rule (impact): selectors" so the report says what to fix. Polled: some
  // ARIA wiring (Base UI's checkbox labels) lands only after hydration.
  await expect
    .configure({ soft: true })
    .poll(
      async () => {
        const { violations } = await new AxeBuilder({ page })
          .withTags(AXE_TAGS)
          .analyze();
        return violations.map(
          (v) =>
            `${v.id} (${v.impact ?? "n/a"}): ${v.nodes
              .slice(0, 5)
              .map((n) => n.target.join(" "))
              .join(", ")}`,
        );
      },
      { message: `${label}: axe (${page.url()})`, timeout: 10_000 },
    )
    .toEqual([]);

  // i18n (#357): an Arabic page shows no Latin UI text beyond the allow-list.
  if (checkLatin && locale === "ar") {
    const allowed = new Set(ARABIC_LATIN_ALLOWED);
    const latin = (await findLatinText(page)).filter(
      (word) => !allowed.has(word),
    );
    expect.soft(latin, `${label}: Latin text in Arabic`).toEqual([]);
  }

  // A very tall page can exceed the full-page capture limit: fall back to
  // the viewport rather than fail the route.
  const screenshot = await page
    .screenshot({ fullPage: true })
    .catch(() => page.screenshot());
  await testInfo.attach(`${label}.png`, {
    body: screenshot,
    contentType: "image/png",
  });

  // Token drift (#357): no colour, radius or font size beyond the baseline.
  // Last: it settles running animations, which changes the page.
  await tokens?.check(page, route, label);
};
