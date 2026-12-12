import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { watchPageHealth } from "../helpers/page-health";

// Issue #679: a signed-in user who opened the login page hit React error
// #418 (hydration mismatch). The page now sends them on instead.

for (const locale of ["ar", "en"] as const) {
  test(`signed in: /${locale}/auth/login redirects to the dashboard with a clean console`, async ({
    page,
  }) => {
    const health = watchPageHealth(page);
    await page.goto(localized(pathsConfig.auth.login, locale));

    await expect(page).toHaveURL(
      new RegExp(
        `^[^?#]*/${locale}${pathsConfig.dashboard.user.index}(?:/|$|\\?)`,
      ),
    );
    await page.waitForLoadState("networkidle");
    expect(health.errors).toEqual([]);
  });
}

test("signed in: /auth/login honours an internal redirectTo", async ({
  page,
}) => {
  const health = watchPageHealth(page);
  const target = localized(pathsConfig.dashboard.user.settings.index);
  await page.goto(
    `${localized(pathsConfig.auth.login)}?redirectTo=${encodeURIComponent(target)}`,
  );

  await expect(page).toHaveURL(new RegExp(`${target}$`));
  await page.waitForLoadState("networkidle");
  expect(health.errors).toEqual([]);
});
