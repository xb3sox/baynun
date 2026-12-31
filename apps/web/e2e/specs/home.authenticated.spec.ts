import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { deleteOrganization } from "../helpers/organization";
import {
  seedAppointmentRequest,
  seedConversations,
} from "../helpers/overview-seed";
import { watchPageHealth } from "../helpers/page-health";
import { translator } from "../helpers/translations";
import { withWorkspace } from "../helpers/workspace";

const DEMO_TEXT =
  /MRR|Monthly recurring revenue|Activation rate|Plan distribution|Page views/;

test("a fresh workspace Home shows the setup steps, then tracks the agent", async ({
  page,
}) => {
  const health = watchPageHealth(page);
  await page.goto(localized("/"));
  const runId = Date.now().toString(36) + Math.floor(Math.random() * 1e3);
  const slug = `e2e-home-${runId}`;
  const origin = new URL(page.url()).origin;
  const created = await page.request.post("/api/auth/organization/create", {
    data: { name: `E2E Home ${runId}`, slug },
    headers: { origin },
  });
  expect(
    created.ok(),
    `create organization: ${created.status()} ${await created.text()}`,
  ).toBe(true);
  const { id } = (await created.json()) as { id: string };
  const routes = pathsConfig.dashboard.organization(slug);

  try {
    await page.goto(localized(routes.index));
    const setup = page.getByTestId("home-setup");
    await expect(
      setup.getByRole("heading", { name: "Finish setting up your agent" }),
    ).toBeVisible();
    await expect(setup).toContainText("0 of 5 done");
    const progress = setup.getByRole("progressbar");
    await expect(progress).toHaveAttribute("aria-valuemax", "5");
    await expect(progress).toHaveAttribute("aria-valuenow", "0");
    await expect(setup.locator('[aria-current="step"]')).toHaveAttribute(
      "data-step",
      "create",
    );

    // Hidden by this member, it stays hidden after a reload and comes back.
    await setup
      .getByRole("button", { name: "Hide the setup checklist" })
      .click();
    const hidden = page.getByTestId("home-setup-hidden");
    await expect(hidden).toContainText("0 of 5 done");
    await page.reload();
    await expect(setup).toHaveCount(0);
    await hidden.getByRole("button", { name: "Show setup steps" }).click();
    await expect(setup).toBeVisible();
    await page.reload();
    await expect(setup).toBeVisible();
    await expect(setup.locator('[data-step="create"]')).toHaveAttribute(
      "data-state",
      "todo",
    );
    // The set-up opens where the person left it.
    await expect(setup.locator(`a[href$="/setup/${slug}"]`)).toHaveText(
      "Continue setup",
    );
    // No numbers before there is an agent, and none of the template's demo.
    await expect(page.getByTestId("home-metrics")).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText(DEMO_TEXT);

    const agent = await page.request.post(`/api/organizations/${id}/agents`, {
      data: { name: "Home Bot", slug: `home-${runId}` },
      headers: { origin },
    });
    expect(agent.status()).toBe(201);
    const agentId = ((await agent.json()) as { agent: { id: string } }).agent
      .id;

    await page.reload();
    await expect(setup).toContainText("1 of 5 done");
    await expect(setup.locator('[data-step="create"]')).toHaveAttribute(
      "data-done",
      "true",
    );
    await expect(setup.locator('[data-step="knowledge"]')).toHaveAttribute(
      "data-state",
      "needs-knowledge",
    );
    await expect(setup.locator('a[href$="/knowledge"]')).toHaveText(
      "Add a source",
    );
    // Three numbers Analytics does not repeat, and no trend chart.
    await expect(page.getByTestId("home-needs-you")).toContainText(
      "Nothing needs you right now.",
    );
    const metrics = page.getByTestId("home-metrics");
    await expect(metrics.locator("dt")).toHaveText([
      "Leads captured",
      "Appointment requests",
      "AI credits used",
    ]);
    // The steps lead until customers can reach the agent: all is zero so far.
    const readOrder = async () => {
      // Streamed in: in the page, not yet the hidden copy that waits for it.
      await expect(metrics).toBeVisible();
      await expect(page.getByTestId("home-needs-you")).toBeVisible();
      await expect(setup).toBeVisible();
      const strip = await metrics.boundingBox();
      const queue = await page.getByTestId("home-needs-you").boundingBox();
      const steps = await setup.boundingBox();
      if (!strip || !queue || !steps) throw new Error("Home is not laid out");
      return { strip, queue, steps };
    };
    const before = await readOrder();
    expect(before.steps.y + before.steps.height).toBeLessThanOrEqual(
      before.strip.y,
    );
    expect(before.queue.y + before.queue.height).toBeLessThanOrEqual(
      before.strip.y,
    );
    const details = metrics.getByRole("button", { name: "How credits work" });
    await expect(details).toHaveAttribute("aria-expanded", "false");
    await details.press("Enter");
    // A popover: it opens over the page, not inside the strip.
    await expect(page.locator("[data-slot=popover-content]")).toContainText(
      /test chats too/,
    );
    await details.press("Space");
    await expect(details).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByText("Conversations started")).toHaveCount(0);
    // The chart loads client-only: let the page settle, or an absent chart
    // proves nothing.
    await page.waitForLoadState("networkidle");
    await expect(page.locator("[data-slot=chart-frame]")).toHaveCount(0);
    await expect(page.locator(".recharts-wrapper")).toHaveCount(0);

    // Asking about the workspace opens beside Home (no question is sent).
    await page.getByRole("button", { name: "Ask a question" }).click();
    await expect(
      page.getByTestId("owner-assistant").getByRole("textbox"),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("owner-assistant")).toBeHidden();

    await page.getByRole("link", { name: "Last 30 days" }).click();
    await expect(page).toHaveURL(/\?period=30$/);
    await expect(
      page.getByRole("link", { name: "Last 30 days" }),
    ).toHaveAttribute("aria-current", "page");
    await expect(page.locator("main")).not.toContainText(DEMO_TEXT);

    // Issue #291: once customers can reach the agent, the numbers come first.
    const released = await page.request.post(
      `/api/organizations/${id}/agents/${agentId}/releases`,
      { data: {}, headers: { origin } },
    );
    expect(released.ok(), await released.text()).toBe(true);
    await page.goto(localized(routes.index));
    await expect(setup.locator('[data-step="live"]')).toHaveAttribute(
      "data-done",
      "true",
    );
    const live = await readOrder();
    const stripEnd = live.strip.y + live.strip.height;
    expect(stripEnd).toBeLessThanOrEqual(live.queue.y);
    expect(stripEnd).toBeLessThanOrEqual(live.steps.y);
    await page.waitForTimeout(1_500);
    expect(health.errors).toEqual([]);
  } finally {
    await deleteOrganization(page, slug);
  }
});

test("Home lists a request for next week until the team confirms it", async ({
  page,
}) => {
  await withWorkspace(page, "home-requests", async (workspace) => {
    const requestedAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const id = await seedAppointmentRequest({
      workspaceId: workspace.id,
      agentId: workspace.agentId,
      service: "Dental cleaning",
      requestedAt,
    });
    const home = pathsConfig.dashboard.organization(workspace.slug).index;
    const requests = page
      .getByRole("main")
      .locator('[data-group="appointmentRequests"]');
    for (const locale of ["ar", "en"] as const) {
      await page.goto(localized(home, locale));
      await expect(requests.getByRole("heading")).toContainText(
        translator(locale)("home.attention.appointmentRequests"),
      );
      await expect(requests.getByRole("listitem")).toHaveCount(1);
      await expect(requests).toContainText("Dental cleaning");
      // The day, not only the hour: it is not today.
      await expect(requests.locator("time")).toHaveAttribute(
        "datetime",
        requestedAt.toISOString(),
      );
    }

    const confirmed = await page.request.post(
      `/api/organizations/${workspace.id}/appointments/${id}/confirm`,
      {
        data: { time: requestedAt.toISOString() },
        headers: { origin: new URL(page.url()).origin },
      },
    );
    expect(confirmed.ok(), await confirmed.text()).toBe(true);
    await page.reload();
    await expect(page.getByTestId("home-needs-you")).toBeVisible();
    await expect(requests).toHaveCount(0);
  });
});

test.describe("mobile (375px), Arabic", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("a populated Home shows the numbers, not the trend chart", async ({
    page,
  }) => {
    const health = watchPageHealth(page);
    await page.goto(localized("/"));
    const runId = Date.now().toString(36) + Math.floor(Math.random() * 1e3);
    const slug = `e2e-home-ar-${runId}`;
    const origin = new URL(page.url()).origin;
    const created = await page.request.post("/api/auth/organization/create", {
      data: { name: `E2E Home AR ${runId}`, slug },
      headers: { origin },
    });
    expect(
      created.ok(),
      `create organization: ${created.status()} ${await created.text()}`,
    ).toBe(true);
    const { id } = (await created.json()) as { id: string };
    try {
      const agent = await page.request.post(`/api/organizations/${id}/agents`, {
        data: { name: "مساعد", slug: `home-ar-${runId}` },
        headers: { origin },
      });
      expect(agent.status()).toBe(201);
      const agentId = ((await agent.json()) as { agent: { id: string } }).agent
        .id;
      await seedConversations({
        workspaceId: id,
        agentId,
        daysAgo: [0, 0, 1, 3, 3, 3],
      });

      await page.goto(
        localized(pathsConfig.dashboard.organization(slug).index, "ar"),
      );
      await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
      // Scoped to the page region: while the streamed Home segment is being
      // revealed, its not-yet-moved copy can still sit in a hidden node at the
      // end of <body> (strict-mode violation in Chrome CI run 46354290004).
      const main = page.getByRole("main");
      await expect(main.getByTestId("home-metrics")).toBeVisible();
      await expect(main.getByTestId("home-metrics").locator("dt")).toHaveText([
        "العملاء المحتملون",
        "طلبات المواعيد",
        "المستخدم من رصيد الذكاء الاصطناعي",
      ]);
      // Conversations exist, so zero leads is a real 0, not "no data".
      await expect(
        main.getByTestId("home-metrics").locator("dd").first(),
      ).toHaveText("0");
      // Trends are on Analytics only.
      await page.waitForLoadState("networkidle");
      await expect(main.locator("[data-slot=chart-frame]")).toHaveCount(0);
      await expect(main.locator(".recharts-wrapper")).toHaveCount(0);
      await expect(main).not.toContainText("المحادثات الجديدة");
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
});
