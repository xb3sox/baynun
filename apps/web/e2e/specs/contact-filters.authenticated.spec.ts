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
        csv: "name,email,phone\nNoura Test,noura@example.com,+966500000014\nOmar Test,omar@example.com,\n",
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
    // Neither contact opted out, and the button says so before it is pressed.
    await menu.getByRole("button", { name: "Show 0 contacts" }).click();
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
    // No chip is left, so the Filter button takes the focus.
    await expect(toggle).toBeFocused();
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
    // The number as the list shows it finds the one stored without spaces.
    await search.fill("+966 50 000 0014");
    await expect(omar).toBeHidden();
    await expect(noura).toBeVisible();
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

test("updating a segment keeps every rule it was saved with", async ({
  page,
}) => {
  await installConsentBannerHandler(page);
  await withWorkspace(page, "segment", async ({ id, routes }) => {
    await addContacts(page, id);
    const fields = [
      { key: "name", op: "contains", value: "Test" },
      { key: "email", op: "contains", value: "example.com" },
      { key: "email", op: "set" },
    ];
    const created = await page.request.post(
      `/api/organizations/${id}/contacts/segments`,
      {
        data: { name: "Test people", filter: { fields } },
        headers: { origin: new URL(page.url()).origin },
      },
    );
    expect(created.status(), await created.text()).toBe(201);
    await page.goto(localized(routes.contacts.index, "en"));
    const picker = page.locator("#contacts-segment");
    const omar = page.getByRole("link", { name: "Omar Test" });
    await picker.click();
    await page.getByRole("option", { name: "Test people" }).click();
    await expect(page).toHaveURL(/[?&]segment=/);
    await expect(
      page.getByRole("button", { name: /^Remove filter/ }),
    ).toHaveCount(3);
    await expect(omar).toBeVisible();

    // A change is held apart until it is saved, and can be undone.
    const search = page.getByRole("searchbox", { name: "Search contacts" });
    await search.fill("Noura");
    await expect(picker).toContainText("Edited");
    await expect(omar).toBeHidden();
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(search).toHaveValue("");
    await expect(omar).toBeVisible();

    await search.fill("Noura");
    const update = page.waitForRequest(
      (request) =>
        request.method() === "PATCH" && request.url().includes("/segments/"),
    );
    await page.getByRole("button", { name: "Update", exact: true }).click();
    expect((await update).postDataJSON()).toEqual({
      filter: { q: "Noura", fields },
    });
    await expect(picker).not.toContainText("Edited");
    await expect(omar).toBeHidden();

    // Deleting asks first, and every contact is back.
    await page.getByRole("button", { name: "Actions for Test people" }).click();
    await page.getByRole("menuitem", { name: "Delete segment" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Delete segment" })
      .click();
    await expect(omar).toBeVisible();
    await expect(page).not.toHaveURL(/segment=/);
  });
});

test("a phone saves and updates a segment from the menus", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await installConsentBannerHandler(page);
  await withWorkspace(page, "phone-segment", async ({ id, routes }) => {
    await addContacts(page, id);
    await page.goto(localized(routes.contacts.index, "en"));
    const search = page.getByRole("searchbox", { name: "Search contacts" });
    const omar = page.getByRole("link", { name: "Omar Test" });
    await expect(omar).toBeVisible();
    const menu = page.getByRole("button", { name: "Actions for Contacts" });
    const save = page.getByRole("menuitem", { name: "Save as segment" });
    // Nothing to save while every contact shows.
    await menu.click();
    await expect(
      page.getByRole("menuitem", { name: "Custom fields" }),
    ).toBeVisible();
    await expect(save).toHaveCount(0);
    await page.keyboard.press("Escape");

    // The filter sheet has its own way out, beside its title.
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Filter" });
    await sheet.getByRole("button", { name: "Close", exact: true }).click();
    await expect(sheet).toBeHidden();

    await search.fill("Test");
    await expect(
      page.getByRole("button", { name: "Save as segment" }),
    ).toBeHidden();
    await menu.click();
    await save.click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Segment name").fill("Phone people");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    const picker = page.locator("#contacts-segment");
    await expect(picker).toContainText("Phone people");

    await search.fill("Noura");
    await expect(picker).toContainText("Edited");
    await expect(omar).toBeHidden();
    const segmentMenu = page.getByRole("button", {
      name: "Actions for Phone people",
    });
    await segmentMenu.click();
    await page.getByRole("menuitem", { name: "Undo", exact: true }).click();
    await expect(search).toHaveValue("Test");
    await expect(omar).toBeVisible();

    await search.fill("Noura");
    await expect(picker).toContainText("Edited");
    await segmentMenu.click();
    const update = page.waitForRequest(
      (request) =>
        request.method() === "PATCH" && request.url().includes("/segments/"),
    );
    await page.getByRole("menuitem", { name: "Update", exact: true }).click();
    expect((await update).postDataJSON()).toEqual({ filter: { q: "Noura" } });
    await expect(picker).not.toContainText("Edited");
    await expect(omar).toBeHidden();
  });
});
