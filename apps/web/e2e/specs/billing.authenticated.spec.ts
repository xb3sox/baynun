import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { CURRENCY_AMOUNT } from "../helpers/currency";
import { deleteOrganization } from "../helpers/organization";
import { watchPageHealth } from "../helpers/page-health";
import { DashboardPage } from "../pages/dashboard.page";

test("workspace billing settings show the plan picker and top-up packs, no template plans", async ({
  page,
}) => {
  const dashboard = new DashboardPage(page);

  await dashboard.goto();
  await dashboard.waitForReady();
  const slug = await dashboard.createOrganization(
    `E2E Billing ${Date.now().toString(36)}`,
  );

  try {
    const health = watchPageHealth(page);
    const { billing } = pathsConfig.dashboard.organization(slug).settings;
    await page.goto(localized(billing));
    await expect(
      page.getByText("Billing is not enabled yet", { exact: true }),
    ).toBeVisible();
    for (const limit of [
      "Up to 3 agents",
      "Up to 100 AI credits per month",
      "Up to 20 knowledge sources per agent",
      "Up to 25 MB of storage",
    ]) {
      await expect(page.getByText(limit)).toBeVisible();
    }

    // The owner sees the (empty) tax invoices list; no payments exist here.
    const invoices = page.getByTestId("billing-invoices");
    await expect(invoices.getByText("Invoices", { exact: true })).toBeVisible();
    await expect(page.getByTestId("billing-invoices-empty")).toHaveText(
      "No invoices yet. An invoice appears here after each confirmed payment.",
    );

    // The owner sees the configured top-up packs (#425), each with a Buy
    // button (not clicked: it opens the paid provider's hosted invoice).
    const topUps = page.getByTestId("billing-topups");
    await expect(
      topUps.getByText("Buy more AI credits", { exact: true }),
    ).toBeVisible();
    await expect(topUps.getByTestId("billing-topup-pack")).toHaveCount(2);
    await expect(topUps.getByText("1,000 AI credits")).toBeVisible();
    await expect(topUps.getByText("49.00 SAR, incl. VAT")).toBeVisible();
    await expect(
      topUps.getByRole("button", { name: "Buy 5,000 AI credits" }),
    ).toBeEnabled();

    // The owner sees the plan picker (#590). Paid checkout is off, so each
    // plan offers "Talk to us" instead of a checkout button.
    const plans = page.getByTestId("billing-plans");
    await expect(plans.getByText("Plans", { exact: true })).toBeVisible();
    await expect(plans.getByTestId("billing-plan")).toHaveCount(2);
    await expect(plans.getByText("Talk to us").first()).toBeVisible();

    // Whole page but the top-up packs and plan picker, sidebar included: no
    // template catalog copy anywhere.
    await topUps.evaluate((card) => card.remove());
    await plans.evaluate((card) => card.remove());
    const text = await page.locator("body").innerText();
    expect(text).not.toMatch(CURRENCY_AMOUNT);
    for (const name of [
      "Free",
      "Premium",
      "Enterprise",
      "Bestseller",
      "Upgrade",
    ]) {
      expect(text).not.toContain(name);
    }
    expect(health.errors).toEqual([]);
  } finally {
    await deleteOrganization(page, slug);
  }
});

// The suite runs with BILLING_PROVIDER=sandbox (playwright.config.ts): Buy
// opens the in-app sandbox invoice instead of Moyasar, against the same
// production build.
test("a top-up checkout runs end to end through the billing sandbox", async ({
  page,
}) => {
  const dashboard = new DashboardPage(page);

  await dashboard.goto();
  await dashboard.waitForReady();
  const slug = await dashboard.createOrganization(
    `E2E Sandbox ${Date.now().toString(36)}`,
  );

  try {
    const { billing } = pathsConfig.dashboard.organization(slug).settings;
    await page.goto(localized(billing));
    const billingUrl = page.url();

    await page
      .getByTestId("billing-topups")
      .getByRole("button", { name: "Buy 1,000 AI credits" })
      .click();

    await page.waitForURL(/\/api\/billing\/sandbox\/invoices\/sbx_inv_/);
    await expect(page.getByTestId("sandbox-invoice-status")).toHaveText(
      "initiated",
    );
    await expect(page.getByText("49.00 SAR")).toBeVisible();

    await page.getByRole("button", { name: "Pay", exact: true }).click();
    await page.waitForURL(billingUrl);
    await expect(page.getByTestId("billing-topups")).toBeVisible();
  } finally {
    await deleteOrganization(page, slug);
  }
});
