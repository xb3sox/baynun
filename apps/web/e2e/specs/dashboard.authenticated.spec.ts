import { expect, test, type Page } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { e2eUser, localized } from "../constants";
import { deleteOrganization } from "../helpers/organization";
import { watchPageHealth } from "../helpers/page-health";
import { DashboardPage } from "../pages/dashboard.page";
import { SettingsPage } from "../pages/settings.page";

test("dashboard loads with a persisted session", async ({ page }) => {
  const health = watchPageHealth(page);
  const dashboard = new DashboardPage(page);

  await dashboard.goto();
  await dashboard.waitForReady();

  // Settle: late hydration errors and reload loops surface after first paint.
  await page.waitForTimeout(3_000);
  expect(health.documentLoads()).toBe(1);
  expect(health.errors).toEqual([]);
});

test("user can open account settings", async ({ page }) => {
  const health = watchPageHealth(page);
  const settings = new SettingsPage(page);

  await settings.goto();
  await settings.waitForReady();

  const expectedName = e2eUser.email.split("@")[0] ?? "";
  await expect(page.locator("#user-edit-name")).toHaveValue(expectedName);

  // Settle: late hydration errors and reload loops surface after first paint.
  await page.waitForTimeout(3_000);
  expect(health.documentLoads()).toBe(1);
  expect(health.errors).toEqual([]);
});

test("account settings hydrate cleanly for a workspace owner on mobile", async ({
  page,
}) => {
  // #355: the layout and page shared one request QueryClient, so the layout
  // could ship the delete-blocker query as "pending" and the page hydrated
  // without it (React #418), only when the user owns a workspace.
  test.setTimeout(90_000);
  const dashboard = new DashboardPage(page);
  const settings = new SettingsPage(page);

  await dashboard.goto();
  await dashboard.waitForReady();
  const slug = await dashboard.createOrganization(
    `E2E Hydration ${Date.now().toString(36)}`,
  );

  try {
    // The mismatch showed at 390 px; the page objects' ready checks are
    // desktop-only, so switch after creating the workspace.
    await page.setViewportSize({ width: 390, height: 844 });
    for (let attempt = 0; attempt < 3; attempt++) {
      const health = watchPageHealth(page);
      await settings.goto();
      // React streaming briefly keeps a hidden copy of the page (#S:n) until
      // it swaps it in: wait for one form before the strict visibility check.
      await expect(page.locator("#user-edit-name")).toHaveCount(1);
      await expect(page.locator("#user-edit-name")).toBeVisible();
      await page.waitForTimeout(1_500);
      expect(health.errors).toEqual([]);
    }
  } finally {
    await deleteOrganization(page, slug);
  }
});

test("user creates an organization and an agent, and opens the inbox", async ({
  page,
}) => {
  // Organization + three-step flow + publish + deploy + inbox in one journey.
  test.setTimeout(90_000);
  const runId = Date.now().toString(36);
  const health = watchPageHealth(page);
  const dashboard = new DashboardPage(page);

  await dashboard.goto();
  await dashboard.waitForReady();
  const slug = await dashboard.createOrganization(`E2E Workspace ${runId}`);
  const organization = pathsConfig.dashboard.organization(slug);

  try {
    // Empty agents list points to the new-agent wizard.
    await page.goto(localized(organization.agents.index));
    await page.getByRole("button", { name: "New agent" }).click();
    await expect(page).toHaveURL(/\/agents\/new/);
    await expect(
      page.getByRole("navigation", { name: "Setup steps" }),
    ).toBeVisible();

    // Step 1: the default template ("Any business"), a name, then create.
    await expect(
      page.getByRole("radio", { name: "Any business" }),
    ).toBeChecked();
    await page.getByLabel("Agent Name").fill("E2E Support Bot");
    await page.getByRole("button", { name: "Create agent" }).click();

    // Step 2: knowledge. No outbound internet in E2E: skip to the test.
    await expect(
      page.getByRole("heading", { name: "Add what your agent knows" }),
    ).toBeFocused();
    await expect(page).toHaveURL(/step=knowledge&agent=/);
    await expect(page.getByText("No knowledge yet")).toBeVisible();
    await page.getByRole("button", { name: "Skip for now and test" }).click();

    // Step 3: the real playground chat, with the template's questions.
    await expect(
      page.getByRole("heading", { name: "Try your agent" }),
    ).toBeFocused();
    await expect(page).toHaveURL(/step=preview&agent=/);
    await expect(page.getByLabel("Playground message")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "What services do you offer?" }),
    ).toBeVisible();

    // Step 4: publish, see the embed code, then allow a domain in Deploy.
    await page.getByRole("button", { name: "Continue to go live" }).click();
    await expect(page.getByRole("heading", { name: "Go live" })).toBeVisible();
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(page.getByText("E2E Support Bot is published.")).toBeVisible();
    await expect(page.getByLabel("Embed code for this agent")).toContainText(
      "data-agent-id=",
    );
    const liveUrl = page.url();
    await page.getByRole("button", { name: "Allow my site address" }).click();
    await expect(page).toHaveURL(/\/agents\/[^/]+\/deploy$/);
    await expect(
      page.getByRole("heading", { name: "Put the agent on your website" }),
    ).toBeVisible();

    // With a website added, its host is allowed in one click, and stays.
    const host = `shop-${runId}.example`;
    await page.goto(
      `${liveUrl}&site=${encodeURIComponent(`https://${host}/`)}`,
    );
    const allowCard = page.getByTestId("allow-site-domain");
    await expect(allowCard).toContainText(host);
    await allowCard
      .getByRole("button", { name: "Allow my site address" })
      .click();
    await expect(allowCard.getByRole("status")).toHaveText("Allowed");
    await expect(allowCard.getByRole("status")).toBeFocused();
    await page.reload();
    await expect(
      page.getByTestId("allow-site-domain").getByRole("status"),
    ).toHaveText("Allowed");

    await page.goto(localized(organization.agents.index));
    await expect(page.getByText("E2E Support Bot").first()).toBeVisible();

    await page.goto(localized(organization.inbox.index));
    await expect(
      page.getByRole("complementary", { name: "Conversations" }),
    ).toBeVisible();
    await expect(page.getByText("No conversations here")).toBeVisible();
    expect(health.errors).toEqual([]);
  } finally {
    await deleteOrganization(page, slug);
  }
});

test("an Arabic-named agent is created from the Arabic flow", async ({
  page,
}) => {
  const runId = Date.now().toString(36);
  const dashboard = new DashboardPage(page);

  await dashboard.goto();
  await dashboard.waitForReady();
  const slug = await dashboard.createOrganization(`E2E Arabic ${runId}`);
  const organization = pathsConfig.dashboard.organization(slug);
  const arabicName = "مساعد خدمة العملاء";

  try {
    await page.goto(localized(organization.agents.new, "ar"));
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await page.getByRole("radio", { name: "عيادة" }).check();
    await page.getByLabel("اسم الوكيل").fill(arabicName);
    await page.getByRole("button", { name: "أنشئ الوكيل" }).click();
    await expect(
      page.getByRole("heading", { name: "زوّد وكيلك بمعلوماتك" }),
    ).toBeVisible();
    await expect(page).toHaveURL(/step=knowledge&agent=/);

    // The old client-side slug was empty for Arabic names; the server now
    // generates a valid one.
    const agentId = new URL(page.url()).searchParams.get("agent");
    expect(agentId).toBeTruthy();
    const orgId = await organizationId(page, slug);
    const res = await page.request.get(
      `/api/organizations/${orgId}/agents/${agentId}`,
    );
    expect(res.ok()).toBe(true);
    const body = (await res.json()) as {
      agent: { name: string; slug: string; suggestedPrompts: string[] };
    };
    expect(body.agent.name).toBe(arabicName);
    expect(body.agent.slug).toMatch(/^agent-[a-z0-9]{5}$/);
    // The clinic template's Arabic starter questions came with it.
    expect(body.agent.suggestedPrompts).toContain("كم سعر الكشف؟");
  } finally {
    await deleteOrganization(page, slug);
  }
});

const organizationId = async (page: Page, slug: string) => {
  const list = await page.request.get("/api/auth/organization/list");
  const orgs = list.ok()
    ? ((await list.json()) as { id: string; slug: string }[])
    : [];
  return orgs.find((org) => org.slug === slug)?.id;
};
