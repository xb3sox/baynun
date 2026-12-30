import { expect, test } from "@playwright/test";

import { localized } from "../constants";
import { installConsentBannerHandler } from "../helpers/consent";
import { withWorkspace } from "../helpers/workspace";

import type { Page } from "@playwright/test";

/** An empty workspace has nothing to filter, so it gets two contacts first. */
const addContacts = async (page: Page, workspaceId: string) => {
  const res = await page.request.post(
    `/api/organizations/${workspaceId}/contacts/import`,
    {
      data: {
        csv: "name,email\nNoura Test,noura@example.com\nOmar Test,omar@example.com\n",
        dryRun: false,
      },
      headers: { origin: new URL(page.url()).origin },
    },
  );
  expect(res.ok(), `import: ${res.status()} ${await res.text()}`).toBe(true);
};

test("mobile contacts keep active filters across collapse and resize", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await installConsentBannerHandler(page);
  await withWorkspace(page, "filters", async ({ id, routes }) => {
    await addContacts(page, id);
    await page.goto(localized(routes.contacts.index, "en"));
    const toggle = page.getByRole("button", { name: /^Filter/ });
    const menu = page.getByRole("dialog");
    const optedOut = menu.getByRole("radio", {
      name: "Opted out",
      exact: true,
    });
    const chip = page.getByText("WhatsApp: Opted out", { exact: true });
    // While the page streams in, a second copy can exist for a moment.
    await expect(toggle).toHaveCount(1);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(menu).toBeHidden();
    await toggle.press("Enter");
    await optedOut.click();
    await expect(optedOut).toBeChecked();
    await menu.getByRole("button", { name: "Show results" }).click();
    await expect(menu).toBeHidden();
    await expect(toggle).toContainText("1");
    await expect(chip).toBeVisible();
    await expect(page).toHaveURL(/[?&]whatsapp=out/);
    await page.setViewportSize({ width: 1024, height: 812 });
    await expect(toggle).toContainText("1");
    await expect(chip).toBeVisible();
    await toggle.click();
    await expect(optedOut).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await page
      .getByRole("button", { name: /remove.*WhatsApp: Opted out/i })
      .click();
    await expect(chip).toBeHidden();
    await expect(page).not.toHaveURL(/whatsapp=/);
    await expect(page.getByRole("link", { name: "Omar Test" })).toBeVisible();
  });
});

test("contacts keep the search after a contact, and never in the address", async ({
  page,
}) => {
  await installConsentBannerHandler(page);
  await withWorkspace(page, "search", async ({ id, routes }) => {
    await addContacts(page, id);
    await page.goto(localized(routes.contacts.index, "en"));
    const search = page.getByRole("searchbox", { name: "Search contacts" });
    const noura = page.getByRole("link", { name: "Noura Test" });
    const omar = page.getByRole("link", { name: "Omar Test" });
    await expect(omar).toBeVisible();
    await search.fill("Noura");
    await expect(omar).toBeHidden();
    expect(page.url()).not.toContain("Noura");
    await noura.click();
    await page.waitForURL(/\/contacts\/[^/]+$/);
    await page.getByRole("link", { name: "All contacts" }).click();
    await expect(search).toHaveValue("Noura");
    await expect(noura).toBeFocused();
    await expect(omar).toBeHidden();
    expect(page.url()).not.toContain("Noura");
  });
});
