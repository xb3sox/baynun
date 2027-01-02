import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { deleteOrganization } from "../helpers/organization";
import { seedConversations } from "../helpers/overview-seed";
import { watchPageHealth } from "../helpers/page-health";
import { withWorkspace } from "../helpers/workspace";

test("Analytics guides an empty workspace, then shows real numbers with deltas", async ({
  page,
}) => {
  const health = watchPageHealth(page);
  await page.goto(localized("/"));
  const runId = Date.now().toString(36) + Math.floor(Math.random() * 1e3);
  const slug = `e2e-analytics-${runId}`;
  const origin = new URL(page.url()).origin;
  const created = await page.request.post("/api/auth/organization/create", {
    data: { name: `E2E Analytics ${runId}`, slug },
    headers: { origin },
  });
  expect(
    created.ok(),
    `create organization: ${created.status()} ${await created.text()}`,
  ).toBe(true);
  const { id } = (await created.json()) as { id: string };
  const routes = pathsConfig.dashboard.organization(slug);

  try {
    await page.goto(localized(routes.analytics));
    // Scoped to the page region: while a streamed segment is revealed, its
    // not-yet-moved copy can still sit in a hidden node at the end of <body>.
    const main = page.getByRole("main");
    await expect(
      main.getByRole("heading", { level: 1, name: "Analytics" }),
    ).toBeVisible();
    const empty = main.getByTestId("analytics-empty");
    await expect(empty).toContainText("Analytics start with your agent");
    // Guidance, not zero charts.
    await expect(main.locator(".recharts-wrapper")).toHaveCount(0);

    const agent = await page.request.post(`/api/organizations/${id}/agents`, {
      data: { name: "Analytics Bot", slug: `analytics-${runId}` },
      headers: { origin },
    });
    expect(agent.status()).toBe(201);
    const agentId = ((await agent.json()) as { agent: { id: string } }).agent
      .id;

    await page.reload();
    await expect(empty).toContainText("No conversations in this period");

    // Two in the last 7 days, one in the 7 days before.
    await seedConversations({ workspaceId: id, agentId, daysAgo: [0, 1, 9] });
    await page.reload();
    await expect(empty).toHaveCount(0);
    const conversations = main
      .locator("dt", { hasText: "Conversations started" })
      .locator("..");
    await expect(conversations.locator("dd").first()).toHaveText("2");
    await expect(
      conversations.locator('[data-slot="metric-delta"]'),
    ).toHaveText("Up from 1. Compared with the previous 7 days");
    await expect(
      main.getByTestId("analytics-channels").locator('[data-channel="widget"]'),
    ).toContainText("Website chat");
    await expect(main.locator(".recharts-wrapper")).toBeVisible();
    // Issue #291: Home's numbers stay on Home; no tile on both pages.
    for (const homeOnly of [
      "Leads captured",
      "Appointment requests",
      "AI credits used",
    ]) {
      await expect(main.locator("dt", { hasText: homeOnly })).toHaveCount(0);
    }

    await main.getByRole("link", { name: "Last 90 days" }).click();
    await expect(page).toHaveURL(/\?period=90$/);
    await expect(conversations.locator("dd").first()).toHaveText("3");
    // Too many days for a bar each: the chart counts weeks and says so.
    await expect(
      main.getByRole("heading", { name: "Conversations per week" }),
    ).toBeVisible();

    // Arabic on a phone: translated labels and deltas, time running right to
    // left, no horizontal scroll.
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(localized(routes.analytics, "ar"));
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(main).toContainText("مقارنة بالأيام الـ7 السابقة");
    await expect(
      main.getByTestId("analytics-channels").locator('[data-channel="widget"]'),
    ).toContainText("محادثة الموقع");
    const ticks = main.locator(
      ".recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value",
    );
    await expect.poll(() => ticks.count()).toBeGreaterThan(1);
    const tickX = await ticks.evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect().x),
    );
    expect(tickX[0]!).toBeGreaterThan(tickX.at(-1)!);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow).toBe(false);
    await page.waitForTimeout(1_500);
    expect(health.errors).toEqual([]);
  } finally {
    await deleteOrganization(page, slug);
  }
});

for (const locale of ["en", "ar"] as const) {
  test(`${locale}: the team date range fits its form on a narrow phone`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await withWorkspace(page, "team-range", async ({ routes }) => {
      await page.goto(localized(routes.analyticsTeam, locale));
      // In the page region: a streamed copy can still sit hidden in <body>.
      const apply = page
        .getByRole("main")
        .getByTestId("team-performance-apply");
      // Nothing to apply until other days are picked.
      const range = page.getByRole("main").locator("#team-performance-range");
      await expect(range).toBeVisible();
      await expect(apply).toHaveCount(0);
      await range.click();
      await page
        .locator('[data-slot="calendar"] [data-range-middle="true"]')
        .first()
        .click();
      await page.keyboard.press("Escape");
      await expect(apply).toBeVisible();
      const overflow = await apply.evaluate((button) => {
        const own = button.getBoundingClientRect();
        const form = button.closest("form")!.getBoundingClientRect();
        return Math.max(own.right - form.right, form.left - own.left);
      });
      expect(overflow).toBeLessThanOrEqual(0);
    });
  });
}
