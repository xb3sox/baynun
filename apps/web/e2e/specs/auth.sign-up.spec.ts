import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized, uniqueEmail } from "../constants";
import { installConsentBannerHandler } from "../helpers/consent";
import { fillPasswordWhenHydrated } from "../helpers/hydration";
import { extractVerificationLink, latestEmailHtml } from "../helpers/mailbox";
import { DashboardPage } from "../pages/dashboard.page";

test("a new user signs up, verifies their email and reaches the dashboard", async ({
  page,
}) => {
  const email = uniqueEmail("signup");
  const dashboard = new DashboardPage(page);

  await installConsentBannerHandler(page);
  await page.goto(localized(pathsConfig.auth.register));
  await fillPasswordWhenHydrated(
    page,
    page.locator("#register-password"),
    `E2e-${Date.now()}-pass!`,
  );
  await page.locator("#register-email").fill(email);
  // Feeds the signup sources report in the admin funnel.
  await page.locator("#register-heard-from").click();
  await page.getByRole("option", { name: "Other", exact: true }).click();
  await page.locator("#register-heard-from-other").fill("A podcast");
  const [signUp] = await Promise.all([
    page.waitForRequest("**/api/auth/sign-up/email"),
    page.locator("#register-form button[type='submit']").click(),
  ]);
  expect(signUp.postDataJSON()).toMatchObject({
    heardFrom: "other",
    heardFromOther: "A podcast",
  });

  await expect(
    page.getByText("Now verify your email to continue", { exact: false }),
  ).toBeVisible();

  let link: string | null = null;
  await expect(async () => {
    const html = await latestEmailHtml(email);
    link = html ? extractVerificationLink(html) : null;
    expect(link).toBeTruthy();
  }).toPass({ timeout: 30_000 });

  await page.goto(link!);
  await dashboard.waitForReady();
});
