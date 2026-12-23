import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { e2eUser, localized, uniqueEmail } from "../constants";
import { fillPasswordWhenHydrated } from "../helpers/hydration";
import { tabTo } from "../helpers/keyboard";
import { translator } from "../helpers/translations";
import { SITE, stubSiteAndApi } from "../helpers/widget-stub";
import { MATRIX_LOCALES, MATRIX_VIEWPORTS } from "../routes";

// Core tasks with the keyboard alone (#142, gate G13): sign in, sign up and
// chat in the widget. The inbox reply: keyboard-tasks.authenticated.spec.ts.

for (const { name, width, height } of MATRIX_VIEWPORTS) {
  test.describe(`keyboard only, ${name}px`, () => {
    test.use({ viewport: { width, height } });

    for (const { locale } of MATRIX_LOCALES) {
      const t = translator(locale, "auth");

      test(`${locale}: sign in`, async ({ page }) => {
        const password = page.locator("#password-login-password");
        await page.goto(localized(pathsConfig.auth.login, locale));
        // Only to know that React has hydrated the form.
        await fillPasswordWhenHydrated(page, password, "x", t("showPassword"));
        await password.clear();

        await tabTo(page, page.locator("#password-login-email"), {
          fromStart: true,
        });
        await page.keyboard.type(e2eUser.email);
        await tabTo(page, password);
        await page.keyboard.type(e2eUser.password);
        await tabTo(
          page,
          page.locator("#password-login-form button[type='submit']"),
        );
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL(new RegExp(`/${locale}/dashboard`), {
          timeout: 15_000,
        });
      });

      test(`${locale}: sign up`, async ({ page }) => {
        const password = page.locator("#register-password");
        await page.goto(localized(pathsConfig.auth.register, locale));
        await fillPasswordWhenHydrated(page, password, "x", t("showPassword"));
        await password.clear();

        await tabTo(page, page.locator("#register-email"), { fromStart: true });
        await page.keyboard.type(uniqueEmail("keyboard"));
        await tabTo(page, password);
        await page.keyboard.type(`E2e-${Date.now()}-pass!`);
        await tabTo(page, page.locator("#register-heard-from"));
        await page.keyboard.press("Enter");
        const options = page.getByRole("option");
        await expect(options.first()).toBeVisible();
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
        await expect(options).toHaveCount(0);
        await expect(page.locator("#register-heard-from")).not.toHaveText(
          t("register.heardFrom.placeholder"),
        );
        await tabTo(page, page.locator("#register-form button[type='submit']"));
        await page.keyboard.press("Enter");
        await expect(
          page.getByRole("heading", { name: t("register.success.title") }),
        ).toBeVisible({ timeout: 15_000 });
      });
    }

    test("widget: open, send, close", async ({ page }) => {
      const streams = await stubSiteAndApi(page, { preChat: false });
      await page.goto(SITE);
      const launcher = page.getByRole("button", { name: "Open chat" });
      await tabTo(page, launcher);
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Bot" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("textbox")).toBeFocused();
      await page.keyboard.type("Hello");
      await page.keyboard.press("Enter");
      await expect(dialog.locator(".msg.assistant").last()).toContainText("Hi");
      expect(streams).toHaveLength(1);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(launcher).toBeFocused();
    });
  });
}
