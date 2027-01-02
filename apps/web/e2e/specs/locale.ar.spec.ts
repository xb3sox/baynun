import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { e2eUser, localized } from "../constants";
import { installConsentBannerHandler } from "../helpers/consent";
import { fillPasswordWhenHydrated } from "../helpers/hydration";
import { deleteOrganization } from "../helpers/organization";
import { watchPageHealth } from "../helpers/page-health";

const SETTLE_MS = 3_000;

test("Arabic login page renders right-to-left with Arabic labels", async ({
  page,
}) => {
  await page.goto(localized(pathsConfig.auth.login, "ar"));

  await expect(page).toHaveURL(/\/ar\/auth\/login/);
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.locator("html")).toHaveAttribute("lang", "ar");
  await expect(
    page.getByRole("heading", { name: "تسجيل الدخول إلى بَيْنُون" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "تسجيل الدخول", exact: true }),
  ).toBeVisible();
});

test("the URL locale wins over a stale locale cookie without reloading", async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([{ name: "locale", value: "en", url: baseURL! }]);
  const health = watchPageHealth(page);

  await page.goto(localized(pathsConfig.auth.login, "ar"));
  await expect(page.locator("html")).toHaveAttribute("lang", "ar");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");

  await page.waitForTimeout(SETTLE_MS);

  await expect(page).toHaveURL(/\/ar\/auth\/login/);
  // The only document load is the goto itself: no redirect, no reload.
  expect(health.documentLoads()).toBe(1);
  expect(health.errors).toEqual([]);
});

test("signed in on /ar: Arabic dashboard and inbox render right-to-left without reload loops or hydration errors", async ({
  page,
}) => {
  const health = watchPageHealth(page);
  await installConsentBannerHandler(page);

  await page.goto(localized(pathsConfig.auth.login, "ar"));
  await fillPasswordWhenHydrated(
    page,
    page.locator("#password-login-password"),
    e2eUser.password,
    "إظهار كلمة المرور",
  );
  await page.locator("#password-login-email").fill(e2eUser.email);
  health.resetDocumentLoads();
  await page.locator("#password-login-form button[type='submit']").click();

  // The only workspace of this person, or the list when there are more.
  await expect(page).toHaveURL(/\/ar\/dashboard(\/|$)/, { timeout: 15_000 });
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.locator("html")).toHaveAttribute("lang", "ar");

  const loadsAtLanding = health.documentLoads();
  // Sign-in lands through at most a document load and one redirect; none may
  // follow.
  await page.waitForTimeout(SETTLE_MS);
  expect(loadsAtLanding).toBeLessThanOrEqual(2);
  expect(health.documentLoads()).toBe(loadsAtLanding);

  const runId = Date.now().toString(36);
  const slug = `e2e-ar-${runId}`;
  const origin = new URL(page.url()).origin;
  const created = await page.request.post("/api/auth/organization/create", {
    data: { name: `E2E Arabic ${runId}`, slug },
    headers: { origin },
  });
  expect(
    created.ok(),
    `create organization: ${created.status()} ${await created.text()}`,
  ).toBe(true);

  try {
    const organization = pathsConfig.dashboard.organization(slug);
    health.resetDocumentLoads();
    await page.goto(localized(organization.index, "ar"));
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");

    // Client-side navigation: no document load may follow the goto.
    await page
      .getByRole("link", { name: "صندوق الوارد", exact: true })
      .first()
      .click();
    await expect(page).toHaveURL(new RegExp(`/ar${organization.inbox.index}$`));
    await expect(
      page.getByRole("complementary", { name: "المحادثات" }),
    ).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");

    await page.waitForTimeout(SETTLE_MS);
    expect(health.documentLoads()).toBe(1);
    expect(health.errors).toEqual([]);
  } finally {
    await deleteOrganization(page, slug);
  }
});
