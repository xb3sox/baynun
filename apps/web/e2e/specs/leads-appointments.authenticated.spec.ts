import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { deleteOrganization } from "../helpers/organization";
import { DashboardPage } from "../pages/dashboard.page";

test("leads and appointments pages open from the nav and show their empty states", async ({
  page,
}) => {
  const runId = Date.now().toString(36);
  const dashboard = new DashboardPage(page);

  await dashboard.goto();
  await dashboard.waitForReady();
  const slug = await dashboard.createOrganization(`E2E Leads ${runId}`);
  const organization = pathsConfig.dashboard.organization(slug);

  try {
    await page.goto(localized(organization.index));
    // Contacts, Leads and Appointments each have their own link in the menu.
    await page
      .getByRole("link", { name: "Contacts", exact: true })
      .first()
      .click();
    await expect(page).toHaveURL(
      new RegExp(`/en${organization.contacts.index}$`),
    );
    await page
      .getByRole("link", { name: "Leads", exact: true })
      .first()
      .click();
    await expect(page).toHaveURL(new RegExp(`/en${organization.leads}$`));
    await expect(
      page.getByRole("heading", { level: 1, name: "Leads" }),
    ).toBeVisible();
    await expect(page.getByText("No leads yet")).toBeVisible();
    // With nobody to search for, the only thing to do is set up the agent.
    await expect(page.getByRole("searchbox")).toBeHidden();
    await expect(
      page.getByRole("button", { name: "Set up an agent" }),
    ).toBeVisible();

    await page
      .getByRole("link", { name: "Appointments", exact: true })
      .first()
      .click();
    await expect(page).toHaveURL(
      new RegExp(`/en${organization.appointments}$`),
    );
    await expect(
      page.getByRole("heading", { level: 1, name: "Appointments" }),
    ).toBeVisible();
    await expect(page.getByText("No appointments yet")).toBeVisible();
    // Nothing to filter yet: the only thing to do is set up the agent.
    await expect(
      page.getByRole("button", { name: "Set up an agent" }),
    ).toBeVisible();
  } finally {
    await deleteOrganization(page, slug);
  }
});
