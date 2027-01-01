import { expect, test, type Locator, type Page } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { watchPageHealth } from "../helpers/page-health";

/** First-visit consent card on the sign-in and sign-up pages (#215, #92). */

const viewports = [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
  // Short and wide, with no room for the card beside the form.
  { width: 1080, height: 500 },
] as const;

/**
 * The chat example stands beside the sign-up form from 1280px, and gives way
 * to the card in a low window. The sizes keep clear of both limits: WebKit
 * leaves a classic scrollbar out of the media-query width.
 */
const registerViewports = [
  { width: 1440, height: 900, hasExample: true },
  { width: 1440, height: 600, hasExample: false },
  { width: 1080, height: 500, hasExample: false },
  { width: 390, height: 844, hasExample: false },
] as const;

const copy = {
  ar: { title: "خصوصيتك تهمّنا", dialog: "إعدادات الخصوصية", dir: "rtl" },
  en: {
    title: "We value your privacy",
    dialog: "Privacy Settings",
    dir: "ltr",
  },
} as const;

const intersects = async (a: Locator, b: Locator) => {
  const [boxA, boxB] = await Promise.all([a.boundingBox(), b.boundingBox()]);
  if (!boxA || !boxB) throw new Error("element is not laid out");
  return (
    boxA.x < boxB.x + boxB.width &&
    boxB.x < boxA.x + boxA.width &&
    boxA.y < boxB.y + boxB.height &&
    boxB.y < boxA.y + boxA.height
  );
};

/** What makes a button prominent: fill, text colour, weight and size. */
const look = (button: Locator) =>
  button.evaluate((el) => {
    const style = getComputedStyle(el);
    return [
      style.backgroundColor,
      style.color,
      style.fontWeight,
      Math.round(el.getBoundingClientRect().height),
    ];
  });

const openLogin = async (page: Page, locale: keyof typeof copy) => {
  await page.goto(localized(pathsConfig.auth.login, locale));
  const banner = page.getByTestId("consent-banner-root");
  await expect(banner).toBeVisible();
  await expect(page.getByTestId("consent-banner-title")).toHaveText(
    copy[locale].title,
  );
  await expect(banner).toHaveAttribute("dir", copy[locale].dir);
  return banner;
};

for (const locale of ["ar", "en"] as const) {
  for (const viewport of viewports) {
    test(`${locale} ${viewport.width}px: consent card stays off the sign-in form`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      const health = watchPageHealth(page);
      await openLogin(page, locale);

      const card = page.getByTestId("consent-banner-card");
      const submit = page.locator("#password-login-form button[type='submit']");
      await expect(submit).toBeVisible();
      await submit.scrollIntoViewIfNeeded();
      expect(await intersects(card, submit)).toBe(false);
      await submit.click({ trial: true });

      for (const field of [
        "#password-login-email",
        "#password-login-password",
      ]) {
        expect(await intersects(card, page.locator(field))).toBe(false);
      }

      // The chat example belongs to sign-up: nothing competes with the form.
      await expect(page.getByTestId("auth-chat-vignette")).toBeHidden();

      // Reject and accept carry equal weight.
      const reject = page.getByTestId("consent-banner-reject-button");
      const accept = page.getByTestId("consent-banner-accept-button");
      expect(await look(reject)).toEqual(await look(accept));

      expect(health.errors).toEqual([]);
    });
  }

  for (const { hasExample, ...viewport } of registerViewports) {
    test(`${locale} ${viewport.width}x${viewport.height}: consent card stays off the sign-up form and its example`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      const health = watchPageHealth(page);
      await page.goto(localized(pathsConfig.auth.register, locale));

      const card = page.getByTestId("consent-banner-card");
      await expect(card).toBeVisible();
      for (const field of [
        "#register-email",
        "#register-password",
        "#register-heard-from",
        "#register-form button[type='submit']",
      ]) {
        await page.locator(field).scrollIntoViewIfNeeded();
        expect(await intersects(card, page.locator(field))).toBe(false);
      }

      const vignette = page.getByTestId("auth-chat-vignette");
      if (hasExample) {
        await expect(vignette).toBeVisible();
        expect(await intersects(card, vignette)).toBe(false);
      } else {
        await expect(vignette).toBeHidden();
      }

      expect(health.errors).toEqual([]);
    });
  }

  test(`${locale}: the preferences dialog is localized`, async ({ page }) => {
    const health = watchPageHealth(page);
    await openLogin(page, locale);

    await page.getByTestId("consent-banner-customize-button").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(copy[locale].dialog).first()).toBeVisible();
    await expect(
      dialog.locator("xpath=ancestor-or-self::*[@dir][1]"),
    ).toHaveAttribute("dir", copy[locale].dir);

    expect(health.errors).toEqual([]);
  });

  test(`${locale}: Tab passes the form fields, then Enter answers the card`, async ({
    page,
    browserName,
  }) => {
    // WebKit skips buttons on Tab unless the OS setting is on.
    test.skip(browserName === "webkit", "Tab does not reach buttons in WebKit");
    const health = watchPageHealth(page);
    const banner = await openLogin(page, locale);

    const reject = page.getByTestId("consent-banner-reject-button");
    let passedEmail = false;
    for (let step = 0; step < 60; step++) {
      await page.keyboard.press("Tab");
      const id = await page.evaluate(() => document.activeElement?.id ?? "");
      if (id === "password-login-email") passedEmail = true;
      if (await reject.evaluate((el) => el === document.activeElement)) break;
    }
    await expect(reject).toBeFocused();
    expect(passedEmail).toBe(true);
    await page.keyboard.press("Enter");
    await expect(banner).toBeHidden();

    expect(health.errors).toEqual([]);
  });
}

for (const sample of [
  {
    locale: "ar",
    width: 320,
    title: "تخصيص المظهر",
    dark: "داكن",
    close: "إغلاق",
    radius: "استدارة الزوايا",
  },
  {
    locale: "en",
    width: 1280,
    title: "Customize theme",
    dark: "Dark",
    close: "Close",
    radius: "Radius",
  },
] as const) {
  test(`${sample.locale} appearance is usable with a consent decision still pending`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: sample.width, height: 820 });
    await page.goto(localized(pathsConfig.marketing.pricing, sample.locale));
    const banner = page.getByTestId("consent-banner-root");
    await expect(banner).toBeVisible();

    const trigger = page.getByRole("button", { name: sample.title });
    await trigger.press("Enter");
    const panel = page.getByRole("dialog", { name: sample.title });
    await expect(panel).toBeVisible();
    await expect(banner).toBeHidden();
    await expect(
      panel.getByRole("slider", { name: sample.radius }),
    ).toHaveAttribute("aria-valuetext", /.+/);

    const dark = panel.getByRole("button", { name: sample.dark, exact: true });
    await dark.click();
    await expect(dark).toHaveAttribute("aria-pressed", "true");
    await panel
      .getByRole("button", { name: sample.close, exact: true })
      .click();
    await expect(panel).toBeHidden();
    await expect(banner).toBeVisible();
    await expect(trigger).toBeFocused();
  });
}
