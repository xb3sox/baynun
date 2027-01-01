import { expect, test } from "@playwright/test";

import { localized } from "../constants";
import { watchPageHealth } from "../helpers/page-health";
import { withWorkspace } from "../helpers/workspace";

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("settings sections share one sub-nav, and old URLs redirect", async ({
  page,
}) => {
  const health = watchPageHealth(page);
  await withWorkspace(page, "settings", async ({ slug, routes }) => {
    await page.goto(localized(routes.settings.index));
    const nav = page.getByRole("navigation", { name: "Settings" });
    await expect(nav.getByRole("link")).toHaveText([
      "Workspace",
      "Team",
      "Channels",
      "Integrations",
      "Automation",
      "Billing",
      "Data & privacy",
      "Audit log",
    ]);
    await expect(nav.getByRole("link", { name: "Workspace" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    await nav.getByRole("link", { name: "Team" }).click();
    await expect(page).toHaveURL(new RegExp(`/en${escape(routes.members)}$`));
    await expect(nav.getByRole("link", { name: "Team" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    // Pre-#95 URLs land on the moved pages, query intact.
    await page.goto(localized(`/dashboard/${slug}/members`));
    await expect(page).toHaveURL(new RegExp(`/en${escape(routes.members)}$`));
    await page.goto(localized(`/dashboard/${slug}/channels?connect=1`));
    await expect(page).toHaveURL(
      new RegExp(`/en${escape(routes.channels)}\\?connect=1$`),
    );

    // An unknown settings address keeps the section list around its message.
    await page.goto(localized(`${routes.settings.index}/no-such-page`));
    await expect(page.getByText("Page not found")).toBeVisible();
    await expect(nav.getByRole("link")).toHaveCount(8);

    // Delete workspace unlocks only once the workspace name is typed.
    await page.goto(localized(routes.settings.index));
    await page.getByRole("button", { name: "Delete workspace" }).click();
    const dialog = page.getByRole("dialog");
    const confirm = dialog.getByRole("button", { name: "Delete", exact: true });
    await expect(confirm).toBeDisabled();
    // A short viewport must keep the dialog inside the screen and allow
    // scrolling to both the confirmation field and the final action.
    await page.setViewportSize({ width: 960, height: 300 });
    await expect(dialog).toBeInViewport({ ratio: 0.99 });
    const input = dialog.getByRole("textbox");
    await input.fill("not the name");
    await expect(confirm).toBeDisabled();
    const name = await dialog.locator("bdi").innerText();
    expect(name).toMatch(/^E2E settings /);
    await input.fill(name);
    await expect(confirm).toBeEnabled();
    // Disposable workspace: the confirmed delete really runs.
    await confirm.click();
    await expect(page).not.toHaveURL(new RegExp(escape(slug)), {
      timeout: 20_000,
    });
    expect(health.errors).toEqual([]);
  });
});

test("the settings sub-nav is a select on phones", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await withWorkspace(page, "settings-m", async ({ routes }) => {
    await page.goto(localized(routes.settings.index));
    const select = page.getByRole("combobox", { name: "Settings" });
    await expect(select).toBeVisible();
    await select.selectOption({ label: "Billing" });
    await expect(page).toHaveURL(
      new RegExp(`/en${escape(routes.settings.billing)}$`),
    );
    await expect(
      page.getByTestId("billing-usage").getByRole("progressbar"),
    ).toHaveCount(4);
    await expect(page.getByTestId("billing-credits-remaining")).toHaveText("0");
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

test("a section of Integrations and Automation has its own address", async ({
  page,
}) => {
  const health = watchPageHealth(page);
  await withWorkspace(page, "settings-tabs", async ({ routes }) => {
    for (const [route, first, second, address] of [
      [routes.settings.integrations, "API keys", "Stores", "stores"],
      [routes.settings.automation, "Rules", "Quick actions", "macros"],
    ] as const) {
      await page.goto(localized(route));
      await expect(
        page.getByRole("tab", { name: first, exact: true }),
      ).toHaveAttribute("aria-selected", "true");
      const tab = page.getByRole("tab", { name: second, exact: true });
      await tab.click();
      await expect(page).toHaveURL(
        new RegExp(`/en${escape(route)}\\?tab=${address}$`),
      );
      // Not page.reload(): in Firefox that adds a step to the history, on a
      // blank page too, and Back then only undoes the reload.
      await Promise.all([
        page.waitForEvent("load"),
        page.evaluate(() => location.reload()),
      ]);
      await expect(tab).toHaveAttribute("aria-selected", "true");
      await page.goBack();
      await expect(
        page.getByRole("tab", { name: first, exact: true }),
      ).toHaveAttribute("aria-selected", "true");
    }
    expect(health.errors).toEqual([]);
  });
});
