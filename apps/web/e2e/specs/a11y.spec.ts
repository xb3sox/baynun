import { expect, test } from "@playwright/test";

import { localized } from "../constants";
import {
  checkRoute,
  findKeyboardIssues,
  ROUTE_WALK_TIMEOUT,
  openRoute,
  pinTheme,
} from "../helpers/a11y";
import {
  checkReducedMotion,
  checkReflow,
  recordMotion,
  UX_VIEWPORTS,
  tokenBaseline,
} from "../helpers/ux-gates";
import {
  MATRIX_LOCALES,
  MATRIX_THEMES,
  MATRIX_VIEWPORTS,
  publicRoutes,
} from "../routes";

// Route matrix (#96): every public route x locale x theme x viewport, with no
// horizontal overflow and a screenshot per page in the report.

for (const { locale, dir } of MATRIX_LOCALES) {
  for (const theme of MATRIX_THEMES) {
    for (const viewport of MATRIX_VIEWPORTS) {
      test.describe(`${locale} ${theme} ${viewport.name}px`, () => {
        test.use({
          viewport: { width: viewport.width, height: viewport.height },
          // WebKit stops refreshing a fade once it is off screen, so axe read
          // the text at 77% of its colour. It is whole when scrolled to.
          contextOptions: async ({ browserName }, use) => {
            await use(
              browserName === "webkit" ? { reducedMotion: "reduce" } : {},
            );
          },
        });

        test("public routes fit the viewport", async ({ page }, testInfo) => {
          test.setTimeout(publicRoutes.length * 30_000);
          await pinTheme(page, theme);
          const tokens = tokenBaseline(
            testInfo,
            `public-${locale}-${theme}-${viewport.name}`,
          );
          try {
            for (const route of publicRoutes) {
              await test.step(route.name, () =>
                checkRoute(page, testInfo, {
                  locale,
                  dir,
                  theme,
                  viewport: viewport.name,
                  route,
                  checkLatin: true,
                  tokens,
                }),
              );
            }
          } finally {
            tokens.save();
          }
        });
      });
    }
  }
}

// Keyboard pass (#946): Tab through every public page, both languages and
// widths (#142).
for (const { locale } of MATRIX_LOCALES) {
  for (const { name, width, height } of MATRIX_VIEWPORTS) {
    test(`${locale} ${name}px public routes: every Tab stop shows focus, no trap`, async ({
      page,
    }) => {
      test.setTimeout(publicRoutes.length * ROUTE_WALK_TIMEOUT);
      await page.setViewportSize({ width, height });
      for (const route of publicRoutes) {
        await test.step(
          route.name,
          async () => {
            const label = `${locale}-${name}-${route.name}`;
            await openRoute(page, route, locale, label);
            expect
              .soft(await findKeyboardIssues(page), `${label} (${page.url()})`)
              .toEqual([]);
          },
          { timeout: ROUTE_WALK_TIMEOUT },
        );
      }
    });
  }
}

const HERO_CTA = { ar: "جربه على متجرك", en: "Try it on your shop" } as const;
const MAX_TABS = 40;

for (const { locale } of MATRIX_LOCALES) {
  test(`${locale} landing: Tab reaches the main call to action`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(localized("/", locale));
    const cta = page
      .getByRole("main")
      .getByRole("link", { name: HERO_CTA[locale], exact: true })
      .first();
    await expect(cta).toBeVisible();

    let reached = false;
    for (let i = 0; i < MAX_TABS && !reached; i++) {
      await page.keyboard.press("Tab");
      reached = await cta.evaluate(
        (element) => element === document.activeElement,
      );
    }
    expect(reached, `CTA focused within ${MAX_TABS} Tab presses`).toBe(true);
  });

  // WCAG 2.4.1 (#271): every shell opens with a skip link to `#main`, drawn
  // above the phone consent card (2.4.11, focus not obscured).
  for (const path of ["/", "/auth/login", "/auth/register"]) {
    test(`${locale} ${path}: first Tab focuses the skip link`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(localized(path, locale));
      await page.keyboard.press("Tab");
      const skip = page.locator("a[href='#main']");
      await expect(skip).toBeFocused();
      await expect(skip).toBeInViewport();
      const isOnTop = await skip.evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        const hit = document.elementFromPoint(x + width / 2, y + height / 2);
        return !!hit && element.contains(hit);
      });
      expect(isOnTop, "skip link is not covered").toBe(true);
      await page.keyboard.press("Enter");
      await expect(page.locator("#main")).toBeFocused();
    });
  }

  // c15t ships its legal links with `outline: none` (#271, WCAG 2.4.7).
  test(`${locale} consent banner links show a focus ring`, async ({ page }) => {
    await page.goto(localized("/auth/login", locale));
    const link = page.getByTestId("consent-banner-legal-link-privacyPolicy");
    await expect(link).toBeVisible();

    let reached = false;
    for (let i = 0; i < MAX_TABS && !reached; i++) {
      await page.keyboard.press("Tab");
      reached = await link.evaluate(
        (element) => element === document.activeElement,
      );
    }
    expect(reached, `link focused within ${MAX_TABS} Tab presses`).toBe(true);
    await expect(link).toHaveCSS("outline-style", "solid");
    await expect(link).toHaveCSS("outline-width", "2px");
  });
}

test.describe("mobile (375px)", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  for (const { locale } of MATRIX_LOCALES) {
    test(`${locale} marketing menu sheet traps focus and returns it on close`, async ({
      page,
    }) => {
      await page.goto(localized("/", locale));
      const trigger = page.locator("header [data-slot='sheet-trigger']");
      await expect(trigger).toBeVisible();
      // Where space is tight the header keeps one action, the invite; sign-in
      // is in the sheet (#1057). While the opening shows its own invite button,
      // the header's one stays away; past the opening it is there.
      const invite = 'a[href$="#waitlist"]:visible';
      await expect(page.locator(`header ${invite}`)).toHaveCount(0);
      await expect(page.locator(`main ${invite}`).first()).toBeInViewport();
      await page.locator("#try").scrollIntoViewIfNeeded();
      await expect(page.locator(`header ${invite}`)).toHaveCount(1);
      await page.evaluate(() => window.scrollTo({ top: 0 }));
      await expect(page.locator(`header ${invite}`)).toHaveCount(0);
      const signIn = page.locator('header a[href$="/auth/login"]');
      await expect(signIn).toBeHidden();
      await trigger.focus();
      await page.keyboard.press("Enter");

      const sheet = page.getByRole("dialog");
      await expect(sheet).toBeVisible();
      await expect(signIn).toBeHidden();
      await expect(sheet.locator('a[href$="/auth/login"]')).toBeVisible();
      await expect(sheet.locator(invite)).toHaveCount(1);
      const navigation = sheet.getByRole("navigation");
      await expect(navigation).toHaveAccessibleName(/.+/);
      await expect(sheet).toHaveAccessibleName(/.+/);
      const links = navigation.getByRole("link");
      await expect(links).toHaveCount(4);
      await expect(navigation.locator('a[href$="#pricing"]')).toBeVisible();
      for (const link of await links.all()) {
        // The sheet can be visible before the link reaches its full height.
        await expect
          .poll(async () => (await link.boundingBox())?.height ?? 0)
          .toBeGreaterThanOrEqual(44);
      }
      // Inside the open sheet and not one of the trap's focus guards.
      const isFocusInSheet = () =>
        page.evaluate(() => {
          const element = document.activeElement;
          const dialog = document.querySelector('[role="dialog"]');
          return (
            !!element &&
            !!dialog &&
            dialog.contains(element) &&
            !element.hasAttribute("data-base-ui-focus-guard")
          );
        });

      await expect.poll(isFocusInSheet, { message: "after open" }).toBe(true);
      for (let i = 0; i < 10; i++) {
        await page.keyboard.press("Tab");
        await expect
          .poll(isFocusInSheet, { message: `after Tab ${i + 1}` })
          .toBe(true);
      }
      for (let i = 0; i < 4; i++) {
        await page.keyboard.press("Shift+Tab");
        await expect
          .poll(isFocusInSheet, { message: `after Shift+Tab ${i + 1}` })
          .toBe(true);
      }

      await page.keyboard.press("Escape");
      await expect(sheet).toBeHidden();
      await expect(trigger).toBeFocused();
    });
  }
});

// Reflow and reduced motion (#357): every public route at 320 px and 200 %
// zoom with no clipping, and with no movement under reduced motion.
for (const { locale } of MATRIX_LOCALES) {
  for (const viewport of UX_VIEWPORTS) {
    test.describe(`${locale} ux ${viewport.name}`, () => {
      test.use({
        viewport: { width: viewport.width, height: viewport.height },
        contextOptions: { reducedMotion: "reduce" },
      });

      test("public routes reflow and stay still", async ({ page }) => {
        await page.addInitScript(recordMotion);
        test.setTimeout(publicRoutes.length * 30_000);
        for (const route of publicRoutes) {
          await test.step(route.name, async () => {
            const label = `${locale}-${viewport.name}-${route.name}`;
            await openRoute(page, route, locale, label);
            if (viewport.reflow) await checkReflow(page, label);
            if (viewport.motion) await checkReducedMotion(page, label);
          });
        }
      });
    });
  }
}
