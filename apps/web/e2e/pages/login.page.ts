import { expect, type Page } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { installConsentBannerHandler } from "../helpers/consent";
import { fillPasswordWhenHydrated } from "../helpers/hydration";

export class LoginPage {
  constructor(private readonly page: Page) {}

  async goto() {
    await installConsentBannerHandler(this.page);
    await this.page.goto(localized(pathsConfig.auth.login));
    await expect(this.page).toHaveURL(/\/en\/auth\/login/);
  }

  async waitForReady() {
    await expect(
      this.page.getByRole("heading", { name: "Sign in to Baynun" }),
    ).toBeVisible();
  }

  async signIn(email: string, password: string) {
    // Password first: it waits for hydration, which could reset fields.
    await fillPasswordWhenHydrated(
      this.page,
      this.page.locator("#password-login-password"),
      password,
    );
    await this.page.locator("#password-login-email").fill(email);
    await this.page
      .locator("#password-login-form button[type='submit']")
      .click();
  }
}
