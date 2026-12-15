import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { CURRENCY_AMOUNT } from "../helpers/currency";
import { deleteOrganization } from "../helpers/organization";
import { watchPageHealth } from "../helpers/page-health";
import { DashboardPage } from "../pages/dashboard.page";

test("workspace billing settings show the plan picker, no template plans", async ({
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

    // Stripe is the selected provider (#839): Stripe sends the invoices and
    // receipts, so no ZATCA tax invoice list; top-up packs need Moyasar's
    // payment events to grant credits, so none are sold.
    await expect(page.getByTestId("billing-invoices")).toHaveCount(0);
    await expect(page.getByTestId("billing-topups")).toHaveCount(0);

    // The owner sees the plan picker (#590). Paid checkout is off, so each
    // plan offers "Talk to us" instead of a checkout button.
    const plans = page.getByTestId("billing-plans");
    await expect(plans.getByText("Plans", { exact: true })).toBeVisible();
    await expect(plans.getByTestId("billing-plan")).toHaveCount(2);
    await expect(plans.getByText("Talk to us").first()).toBeVisible();

    // Whole page but the plan picker, sidebar included: no template catalog
    // copy anywhere.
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
// production build. The sandbox fakes Moyasar only, so this runs again once
// Moyasar is re-selected after the Saudi CR (#839).
test.skip("a top-up checkout runs end to end through the billing sandbox", async ({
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
