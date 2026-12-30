import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { e2eUser, localized } from "../constants";
import { DashboardPage } from "../pages/dashboard.page";
import { LoginPage } from "../pages/login.page";

test.describe("sign in", () => {
  test("user can sign in with email and password, then sign out", async ({
    page,
  }) => {
    const login = new LoginPage(page);
    const dashboard = new DashboardPage(page);

    await login.goto();
    await login.waitForReady();
    await login.signIn(e2eUser.email, e2eUser.password);
    await dashboard.waitForReady();

    const signedOut = page.waitForResponse(
      (res) => res.url().endsWith("/api/auth/sign-out") && res.ok(),
    );
    await dashboard.signOut(e2eUser.email);
    await signedOut;
    await expect(page).not.toHaveURL(/\/dashboard/, { timeout: 15_000 });

    // The session is gone: the dashboard sends us back to the login page.
    await page.goto(localized(pathsConfig.dashboard.user.index));
    await expect(page).toHaveURL(/\/en\/auth\/login/);
  });

  test("a wrong password keeps the user on the login page", async ({
    page,
  }) => {
    const login = new LoginPage(page);

    await login.goto();
    await login.waitForReady();
    await login.signIn(e2eUser.email, `${e2eUser.password}-wrong`);

    // Beside the form, and only there.
    await expect(
      page.locator("#password-login-form").getByRole("alert"),
    ).toHaveText("Wrong email or password.");
    await expect(
      page.getByText("Wrong email or password.", { exact: true }),
    ).toHaveCount(1);
    await expect(page).toHaveURL(/\/en\/auth\/login/);
  });
});
