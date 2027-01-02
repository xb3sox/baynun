import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { watchPageHealth } from "../helpers/page-health";

import type { Page, Route } from "@playwright/test";

// Playwright's Linux WebKit crashes in its graphics code while the landing
// page animates, and took about 1 in 15 of these tests with it. With reduced
// motion none of 560 failed, though it still crashes unseen (#971). Chrome
// and Firefox still run with motion.
test.use({
  contextOptions: async ({ browserName }, use) => {
    await use(browserName === "webkit" ? { reducedMotion: "reduce" } : {});
  },
});

/** The section is in view and not hidden under the sticky header. */
const expectClearOfHeader = async (target: Page, id: string) => {
  const section = target.locator(`#${id}`);
  await expect(section).toBeInViewport();
  await expect
    .poll(async () => {
      const header = await target.locator("header").first().boundingBox();
      const box = await section.boundingBox();
      return !!header && !!box && box.y >= header.y + header.height - 1;
    })
    .toBe(true);
};

/** The heading is fully visible: below the sticky header, above the fold. */
const expectHeadingClearOfHeader = async (target: Page, id: string) => {
  await expect
    .poll(async () => {
      const header = await target.locator("header").first().boundingBox();
      const box = await target.locator(`#${id}`).boundingBox();
      const height = await target.evaluate(() => window.innerHeight);
      return (
        !!header &&
        !!box &&
        box.y >= header.y + header.height - 1 &&
        box.y + box.height <= height + 1
      );
    })
    .toBe(true);
};

/**
 * The section sits where landing puts it: its top at its scroll margin, just
 * under the sticky header (not merely somewhere in view).
 */
const expectLanded = async (target: Page, id: string) => {
  await expectClearOfHeader(target, id);
  await expect
    .poll(() =>
      target.locator(`#${id}`).evaluate((element) => {
        const margin = Number.parseFloat(
          getComputedStyle(element).scrollMarginTop,
        );
        return Math.abs(element.getBoundingClientRect().top - margin);
      }),
    )
    .toBeLessThanOrEqual(1);
};

const cases = [
  {
    locale: "ar",
    dir: "rtl",
    h1: "عميلك يسأل، وكيلك يرد",
    tryIt: "جربه على متجرك",
    cta: "اطلب دعوة",
    faq: "يأكد المواعيد من نفسه؟",
    answer: "ياخذ طلب الموعد، وفريقك يأكده",
    email: "البريد الإلكتروني",
    join: "اطلب دعوة",
    errors: [
      "أدخل بريدًا إلكترونيًا صحيحًا.",
      "أدخل رابط متجرك، مثل mystore.com.",
      "اختر منصة المتجر.",
      "وافق على تلقي الرسائل لنتمكن من إرسال الدعوة.",
    ],
    failed: "تعذّر إكمال الطلب. حاول مرة أخرى.",
  },
  {
    locale: "en",
    dir: "ltr",
    h1: "Customers ask. Your agent answers.",
    tryIt: "Try it on your shop",
    cta: "Request an invite",
    faq: "Does it confirm appointments by itself?",
    answer: "It takes the request. Your team confirms it",
    email: "Email",
    join: "Request an invite",
    errors: [
      "Enter a valid email address.",
      "Enter your store's address, such as mystore.com.",
      "Choose your store platform.",
      "Agree to receive emails so we can send your invite.",
    ],
    failed: "We couldn’t complete your request. Try again.",
  },
] as const;

for (const {
  locale,
  dir,
  h1,
  tryIt,
  cta,
  faq,
  answer,
  email,
  join,
  errors,
  failed,
} of cases) {
  // Own test without the shared beforeEach: the watcher must see the first
  // document load of a fresh context.
  test(`signed out: /${locale} landing hydrates without errors or reloads`, async ({
    page,
  }) => {
    const health = watchPageHealth(page);
    await page.goto(localized(pathsConfig.index, locale));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(h1);
    await page.waitForLoadState("networkidle");
    expect(health.documentLoads()).toBe(1);
    expect(health.errors).toEqual([]);
  });

  // #299: WebKit has no scroll anchoring, so a web font that swaps in after
  // the anchor landed re-wraps every section above it and carries the FAQ
  // off its landing (Safari CI, ar, first try only). The same in every
  // engine: anchoring off, and the faces held until the anchor has landed
  // on the fallback ones. Own test: a fresh document, no shared beforeEach.
  test(`fresh /${locale}#faq stays landed when web fonts swap in late`, async ({
    page,
  }) => {
    const heldFonts: Route[] = [];
    let isHoldingFonts = true;
    await page.route(/\.woff2$/, async (route) => {
      if (isHoldingFonts) heldFonts.push(route);
      else await route.continue();
    });
    await page.addInitScript(() => {
      const noAnchoring = new CSSStyleSheet();
      noAnchoring.replaceSync("html, body { overflow-anchor: none; }");
      document.adoptedStyleSheets = [noAnchoring];
    });

    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`${localized(pathsConfig.index, locale)}#faq`, {
      waitUntil: "commit",
    });
    await expectLanded(page, "faq");

    isHoldingFonts = false;
    await Promise.all(heldFonts.map((route) => route.continue()));
    await page.waitForFunction(
      () =>
        document.readyState === "complete" &&
        document.fonts.status === "loaded",
    );
    await expectLanded(page, "faq");
  });

  // #299 on a phone: touch, mobile viewport and (where the engine supports
  // it) mobile layout, in every browser project. Firefox has no `isMobile`.
  test.describe(`on a phone (${locale})`, () => {
    test.use({
      viewport: { width: 375, height: 812 },
      hasTouch: true,
      isMobile: async ({ browserName }, use) => {
        await use(browserName !== "firefox");
      },
    });

    // Letters are a little wider on some systems, so the row needs room to
    // spare: without it the page scrolls sideways.
    test(`the header row fits a phone in /${locale}`, async ({ page }) => {
      await page.goto(`/${locale}`);
      await page.evaluate(() => document.fonts.ready);
      for (const width of [320, 360, 375, 390, 412, 430, 440]) {
        await page.setViewportSize({ width, height: 800 });
        const spare = await page.evaluate(() => {
          const row = document.querySelector("header > div");
          const logo = row?.firstElementChild?.getBoundingClientRect();
          const actions = row?.lastElementChild?.getBoundingClientRect();
          if (!row || !logo || !actions) return -1;
          return actions.left >= logo.right
            ? actions.left - logo.right
            : logo.left - actions.right;
        });
        expect.soft(spare, `${width} px`).toBeGreaterThanOrEqual(32);
      }
    });

    test(`fresh /${locale}#faq shows the FAQ heading under the header`, async ({
      page,
    }) => {
      await page.goto(`${localized(pathsConfig.index, locale)}#faq`);
      await expectHeadingClearOfHeader(page, "faq-title");
    });

    test("the mobile nav FAQ link shows the FAQ heading under the header", async ({
      page,
    }) => {
      await page.goto(localized(pathsConfig.index, locale));
      await page.locator("header button[aria-expanded]").last().tap();
      await page.getByRole("dialog").locator(`a[href$="#faq"]`).first().tap();
      await expectHeadingClearOfHeader(page, "faq-title");
    });
  });

  test.describe(`landing page (${locale})`, () => {
    test.beforeEach(async ({ page }) => {
      await page.goto(localized(pathsConfig.index, locale));
    });

    test("renders the localized opening", async ({ page }) => {
      await expect(page.locator("html")).toHaveAttribute("dir", dir);
      await expect(page.locator("html")).toHaveAttribute("lang", locale);

      const heading = page.getByRole("heading", { level: 1 });
      await expect(heading).toHaveCount(1);
      await expect(heading).toHaveText(h1);
    });

    test("the main button leads to the demo field, ready to type in", async ({
      page,
    }) => {
      const hero = page.getByRole("region", { name: h1 });
      const field = page.locator('#try input[name="storeUrl"]');
      // A click before React hydrates jumps without the focus.
      await expect(async () => {
        await hero.getByRole("link", { name: tryIt, exact: true }).click();
        await expect(field).toBeFocused({ timeout: 1000 });
      }).toPass({ timeout: 20_000 });
      await expect(page).toHaveURL(/#try$/);
      await expectClearOfHeader(page, "try");
    });

    // The invite form takes the request whether sign-up is open or
    // invite-only (#1057).
    test("the invite button leads to the form, which says what is missing", async ({
      page,
    }) => {
      const hero = page.getByRole("region", { name: h1 });
      const invite = hero.getByRole("link", { name: cta, exact: true });
      await expect(invite).toHaveAttribute(
        "href",
        `${localized(pathsConfig.index, locale)}#waitlist`,
      );
      await invite.click();
      await expect(page).toHaveURL(/#waitlist$/);
      await expectClearOfHeader(page, "waitlist");

      const form = page.locator("#waitlist form");
      await form.getByRole("button", { name: join, exact: true }).click();
      const field = form.getByLabel(email, { exact: true });
      await expect(field).toHaveAttribute("aria-invalid", "true");
      await expect(field).toBeFocused();
      await expect(form.getByRole("alert")).toHaveText([...errors]);
      await expect(page.getByTestId("waitlist-success")).toHaveCount(0);
    });

    test("the consent card leaves room for what the keyboard reaches", async ({
      page,
    }) => {
      const card = page.getByTestId("consent-banner-card");
      for (const width of [320, 800, 1280, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        await expect(card).toBeVisible();
        const box = await card.boundingBox();
        const reserve = await page.evaluate(() =>
          Number.parseFloat(
            getComputedStyle(document.documentElement).scrollPaddingBottom,
          ),
        );
        expect(800 - (box?.y ?? 0), `${width}px`).toBeLessThanOrEqual(reserve);
      }
    });

    test("a request that fails says so and keeps the answers", async ({
      page,
    }) => {
      await page.route("**/*", (route) =>
        route.request().method() === "POST" &&
        route.request().headers()["next-action"]
          ? route.fulfill({ status: 500, body: "" })
          : route.fallback(),
      );
      await page.goto(`${localized(pathsConfig.index, locale)}#waitlist`);
      const form = page.locator("#waitlist form");
      const field = form.getByLabel(email, { exact: true });
      await field.fill("noor@example.com");
      await form.locator('input[type="url"]').fill("mystore.example");
      await form.getByRole("combobox").first().click();
      await page.getByRole("option").first().click();
      // The closing list gives the focus back to its field.
      await expect(page.getByRole("option")).toHaveCount(0);
      await form.getByRole("checkbox").click();
      // By keyboard: Safari gives a clicked button no focus to keep.
      await form
        .getByRole("button", { name: join, exact: true })
        .press("Enter");
      await expect(page.getByText(failed)).toBeVisible();
      await expect(field).toHaveValue("noor@example.com");
      await expect(
        form.getByRole("button", { name: join, exact: true }),
      ).toBeFocused();
    });

    test("without JavaScript the waitlist gives an address to write to", async ({
      browser,
    }) => {
      const context = await browser.newContext({ javaScriptEnabled: false });
      const page = await context.newPage();
      await page.goto(localized(pathsConfig.index, locale));
      await expect(
        page.locator('#waitlist noscript a[href^="mailto:"]'),
      ).toBeVisible();
      await context.close();
    });

    test("the main button works from another marketing page", async ({
      page,
    }) => {
      await page.goto(localized(pathsConfig.marketing.pricing, locale));
      await page.locator(`header a[href$="#waitlist"]:visible`).first().click();
      await expect(page).toHaveURL(
        new RegExp(`${localized(pathsConfig.index, locale)}#waitlist$`),
      );
      await expectClearOfHeader(page, "waitlist");
    });

    test("FAQ answers open and close from the keyboard", async ({ page }) => {
      const question = page.locator("#faq summary", { hasText: faq });
      const answerText = page.locator("#faq").getByText(answer);

      await expect(answerText).toBeHidden();
      await question.focus();
      await page.keyboard.press("Enter");
      await expect(answerText).toBeVisible();
      await page.keyboard.press("Enter");
      await expect(answerText).toBeHidden();
    });

    // Sections below the hero render lazily (content-visibility: auto); hash
    // targets must still land in view, clear of the sticky header.
    test("hash links land on their deferred sections", async ({
      page,
      context,
    }) => {
      // Desktop header link.
      await page.locator(`header a[href$="#how"]`).first().click();
      await expectClearOfHeader(page, "how");

      // Phone: through the hamburger menu.
      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto(localized(pathsConfig.index, locale));
      await page.locator("header button[aria-expanded]").last().click();
      await page.getByRole("dialog").locator(`a[href$="#faq"]`).first().click();
      await expectClearOfHeader(page, "faq");

      // Fresh document opened at the fragment: placeholder heights still
      // apply (#299: at 375px, the viewport the anchor is reported broken
      // on WebKit/Firefox mobile).
      const fresh = await context.newPage();
      await fresh.setViewportSize({ width: 375, height: 812 });
      await fresh.goto(`${localized(pathsConfig.index, locale)}#faq`);
      await expectClearOfHeader(fresh, "faq");
      await fresh.close();
    });

    test("every phone menu action can be reached on a short screen", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 667, height: 260 });
      const menu = page.getByRole("dialog");
      // A click before React hydrates the button is lost (WebKit, #971).
      await expect(async () => {
        if (!(await menu.isVisible()))
          await page.locator("header button[aria-expanded]").last().click();
        await expect(menu).toBeVisible({ timeout: 1000 });
      }).toPass({ timeout: 20_000 });
      const last = menu.locator("a").last();
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport({ ratio: 1 });
    });

    test("publishes a self canonical and hreflang alternates", async ({
      page,
    }) => {
      const origin = (
        process.env.NEXT_PUBLIC_URL ?? new URL(page.url()).origin
      ).replace(/\/+$/, "");

      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        "href",
        `${origin}/${locale}`,
      );
      for (const alt of ["ar", "en"]) {
        await expect(
          page.locator(`link[rel="alternate"][hreflang="${alt}"]`),
        ).toHaveAttribute("href", `${origin}/${alt}`);
      }
    });
  });
}
