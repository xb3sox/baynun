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
    // A new workspace may be on a trial. Always check the allowance
    // enforced for this workspace, including when the trial has ended.
    const list = await page.request.get("/api/auth/organization/list");
    const orgs = (await list.json()) as { id: string; slug: string }[];
    const id = orgs.find((org) => org.slug === slug)?.id;
    expect(id).toBeTruthy();
    const response = await page.request.get("/api/billing/entitlements", {
      params: { referenceId: id ?? "" },
    });
    expect(response.ok()).toBe(true);
    const { limits, trial } = (await response.json()) as {
      limits: {
        maxAgents: number;
        maxMonthlyMessages: number;
        maxSourcesPerAgent: number;
        maxStorageBytes: number;
      };
      trial: { isActive: boolean } | null;
    };
    const card = page.getByTestId("billing-empty");
    await expect(
      card.getByText(
        trial?.isActive ? "Current trial limits" : "Billing is not enabled yet",
        { exact: true },
      ),
    ).toBeVisible();
    if (trial?.isActive) await expect(card).toContainText("Your trial ends on");
    else await expect(card).toContainText("You are on the free plan");
    await expect(
      card.getByText(
        `Up to ${limits.maxSourcesPerAgent} knowledge sources per agent`,
      ),
    ).toBeVisible();
    // The other limits: the trial card names them, and Usage always does.
    const storage = Math.round(limits.maxStorageBytes / 1024 / 1024);
    if (trial?.isActive) {
      for (const limit of [
        `Up to ${limits.maxAgents} agents`,
        `Up to ${limits.maxMonthlyMessages} AI credits per month`,
        `Up to ${storage} MB of storage`,
      ]) {
        await expect(card.getByText(limit)).toBeVisible();
      }
    }
    const credits = limits.maxMonthlyMessages.toLocaleString("en");
    for (const [meter, limit] of [
      ["messages", `0 of ${credits}`],
      ["agents", `0 of ${limits.maxAgents}`],
      ["storage", `0 MB of ${storage.toLocaleString("en")} MB`],
    ]) {
      await expect(page.getByTestId(`billing-usage-${meter}`)).toContainText(
        limit ?? "",
      );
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
