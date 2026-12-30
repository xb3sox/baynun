import { expect, type Page } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { installConsentBannerHandler } from "../helpers/consent";

export class DashboardPage {
  constructor(private readonly page: Page) {}

  async goto() {
    await installConsentBannerHandler(this.page);
    await this.page.goto(localized(pathsConfig.dashboard.user.index));
  }

  async waitForReady() {
    await expect(this.page).toHaveURL(/\/en\/dashboard\/?$/, {
      timeout: 15_000,
    });
    await expect(
      this.page
        .locator("header")
        .getByRole("button", { name: "Choose a workspace" }),
    ).toBeVisible();
  }

  /** Creates an organization from the dashboard and returns its slug. */
  async createOrganization(name: string) {
    const open = this.page
      .getByRole("main")
      .getByRole("button", { name: "Create organization" });
    const dialog = this.page.getByRole("dialog", {
      name: "Create organization",
    });
    // A click before React hydrates the button is lost (seen on a slow,
    // CPU-throttled browser): click again until the dialog opens.
    await expect(async () => {
      if (!(await dialog.isVisible())) await open.click();
      await expect(dialog).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await dialog.getByLabel("Name").fill(name);
    await dialog.getByRole("button", { name: "Create organization" }).click();

    await expect(this.page).toHaveURL(/\/en\/dashboard\/[^/]+$/, {
      timeout: 15_000,
    });
    const slug = new URL(this.page.url()).pathname.split("/").at(-1);
    expect(slug).toBeTruthy();
    return slug!;
  }

  async signOut(email: string) {
    // The user menu is the avatar button in the top bar; its accessible
    // name carries the user's name and email.
    await this.page
      .locator("header")
      .getByRole("button", { name: email })
      .click();
    await this.page.getByRole("menuitem", { name: "Log out" }).click();
  }
}
