import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { isWhatsAppConnectOn } from "../helpers/beta-flags";
import { deleteOrganization } from "../helpers/organization";
import { watchPageHealth } from "../helpers/page-health";
import { translator } from "../helpers/translations";
import { withWorkspace } from "../helpers/workspace";
import { DashboardPage } from "../pages/dashboard.page";

import type { Page } from "@playwright/test";

const organizationId = async (page: Page, slug: string) => {
  const list = await page.request.get("/api/auth/organization/list");
  const orgs = (await list.json()) as { id: string; slug: string }[];
  const id = orgs.find((org) => org.slug === slug)?.id;
  expect(id).toBeTruthy();
  return id ?? "";
};

test("owner connects a sandbox WhatsApp number, sees the one-time token, and disables it", async ({
  page,
}) => {
  test.skip(!isWhatsAppConnectOn, "WhatsApp connect is off (#849)");
  test.setTimeout(120_000);
  const health = watchPageHealth(page);
  const runId = Date.now().toString(36);
  // Meta phone number ids are globally unique and numeric: never reuse one.
  const phoneNumberId = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const dashboard = new DashboardPage(page);

  await dashboard.goto();
  await dashboard.waitForReady();
  const slug = await dashboard.createOrganization(`E2E Channels ${runId}`);
  const origin = new URL(page.url()).origin;
  const orgId = await organizationId(page, slug);
  const routes = pathsConfig.dashboard.organization(slug);

  try {
    const created = await page.request.post(
      `/api/organizations/${orgId}/agents`,
      {
        data: { name: "Channels Bot", slug: `channels-${runId}` },
        headers: { origin },
      },
    );
    expect(created.status()).toBe(201);

    const second = await page.request.post(
      `/api/organizations/${orgId}/agents`,
      {
        data: { name: "Support Bot", slug: `support-${runId}` },
        headers: { origin },
      },
    );
    expect(second.status()).toBe(201);

    // Open Channels from the settings sub-nav: empty states for both channels.
    await page.goto(localized(routes.settings.index));
    await page
      .getByRole("navigation", { name: "Settings" })
      .getByRole("link", { name: "Channels", exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`/en${routes.channels}$`), {
      timeout: 20_000,
    });
    await expect(
      page.getByRole("heading", { level: 1, name: "Channels" }),
    ).toBeVisible();
    // The list shows every channel; each opens on its own page, with focus
    // on it, and the back link returns to the same row.
    const directory = page.getByRole("navigation", {
      name: "Jump to a channel",
    });
    await expect(directory.getByRole("link")).toHaveCount(8);
    const back = page
      .locator('[id^="channel-"]')
      .getByRole("link", { name: "Channels", exact: true });

    await directory.locator('a[href="#channel-website"]').click();
    await expect(page.locator("#channel-website")).toBeFocused();
    await expect(
      page.getByRole("link", { name: "Open Deploy tab for Channels Bot" }),
    ).toBeVisible();
    await back.click();
    await expect(directory.locator('a[href="#channel-website"]')).toBeFocused();

    await directory.locator('a[href="#channel-email"]').click();
    await expect(page.locator("#channel-email")).toBeFocused();
    await back.click();
    await directory.locator('a[href="#channel-whatsapp"]').click();
    await expect(page.locator("#channel-whatsapp")).toBeFocused();
    await expect(page.getByText("No WhatsApp connection yet")).toBeVisible();
    await expect(
      page.getByText("WhatsApp setup is manual").first(),
    ).toBeVisible();

    // Connect a sandbox number with obviously fake credentials.
    await page.getByRole("link", { name: "Connect WhatsApp" }).first().click();
    // The sheet's name changes with the step, so it is found by its slot.
    const sheet = page.locator('[data-slot="sheet-content"]');
    await expect(sheet.getByText("Connect WhatsApp").first()).toBeVisible();
    await expect(page).toHaveURL(/connect=1/);

    await sheet.getByRole("combobox", { name: "Agent that answers" }).click();
    await page.getByRole("option", { name: "Channels Bot" }).click();
    await sheet
      .getByRole("textbox", { name: /^Phone number ID/ })
      .fill(phoneNumberId);

    const accessToken = sheet.getByLabel(/^Access token/);
    await expect(accessToken).toHaveAttribute("type", "password");
    await expect(accessToken).toHaveAttribute("autocomplete", "off");
    await accessToken.fill("e2e-fake-access-token-not-real");
    await sheet.getByLabel(/^App secret/).fill("e2e-fake-app-secret-not-real");
    await sheet.getByRole("button", { name: /^Show Access token/ }).click();
    await expect(accessToken).toHaveAttribute("type", "text");
    await sheet.getByRole("button", { name: /^Hide Access token/ }).click();

    await sheet.getByRole("button", { name: "Save connection" }).click();

    // The "finish in Meta" step: webhook URL and the verify token, once.
    await expect(
      page.getByRole("heading", { name: "Connection saved. Finish in Meta" }),
    ).toBeVisible();
    await expect(
      sheet.getByText("/api/whatsapp/webhook", { exact: false }).first(),
    ).toBeVisible();
    await expect(sheet.getByText("Shown only once")).toBeVisible();
    const token =
      (await sheet.getByLabel("Verify token", { exact: true }).textContent()) ??
      "";
    expect(token.trim().length).toBeGreaterThanOrEqual(16);
    // Secrets are never echoed back.
    await expect(sheet).not.toContainText("e2e-fake-access-token-not-real");
    await expect(sheet).not.toContainText("e2e-fake-app-secret-not-real");
    await sheet.getByRole("button", { name: "Done" }).click();
    await expect(sheet).toBeHidden();

    // The list shows the sandbox badge; the verify token is gone for good.
    const row = page.getByRole("listitem").filter({ hasText: phoneNumberId });
    await expect(row.getByText("Sandbox", { exact: true })).toBeVisible();
    await expect(row.getByText("Waiting for Meta")).toBeVisible();

    // The test tool exists in the UI exactly when the API reports it.
    const flag = await page.request.get(
      `/api/organizations/${orgId}/whatsapp/connections`,
    );
    const { simulatorEnabled } = (await flag.json()) as {
      simulatorEnabled: boolean;
    };
    const testView = page
      .getByRole("navigation", { name: "WhatsApp sections" })
      .getByRole("link", { name: "Test", exact: true });
    if (simulatorEnabled) {
      await testView.click();
      await expect(page.getByText("WhatsApp simulator")).toBeVisible();
      await page
        .getByRole("navigation", { name: "WhatsApp sections" })
        .getByRole("link", { name: "Numbers", exact: true })
        .click();
    } else {
      await expect(testView).toHaveCount(0);
      await expect(page.getByText("WhatsApp simulator")).toHaveCount(0);
    }
    await expect(page.locator("body")).not.toContainText(token.trim());

    // Manage: secrets show as saved, never as values. Then disable.
    await row.getByRole("link", { name: /^Manage/ }).click();
    const manage = page.locator('[data-slot="sheet-content"]');
    await expect(manage.getByText("Sandbox connection:")).toBeVisible();
    await expect(
      manage.getByLabel("Access token", { exact: true }),
    ).toHaveValue("");
    await expect(manage.getByLabel("App secret", { exact: true })).toHaveValue(
      "",
    );
    await expect(manage.getByText("Saved").first()).toBeVisible();
    await expect(manage).not.toContainText(token.trim());

    // Cancelling the change must keep the original agent on the number.
    await manage.getByRole("combobox", { name: "Agent that answers" }).click();
    await page.getByRole("option", { name: "Support Bot" }).click();
    await manage.getByRole("button", { name: "Save agent" }).click();
    const routing = page.getByRole("dialog", {
      name: "Change the answering agent?",
    });
    await expect(routing).toContainText("Channels Bot");
    await expect(routing).toContainText("Support Bot");
    await expect(routing).toContainText(phoneNumberId);
    await routing.getByRole("button", { name: "Cancel" }).click();
    await expect(routing).toBeHidden();

    // Disabling asks for the number typed back; the button stays locked until
    // it matches.
    await manage.getByRole("button", { name: "Disable" }).click();
    const confirm = page.getByRole("dialog", {
      name: "Disable this connection?",
    });
    const confirmDisable = confirm.getByRole("button", { name: "Disable" });
    await expect(confirm).toContainText("Channels Bot");
    await expect(confirmDisable).toBeDisabled();
    await confirm.getByLabel(/^To confirm, type/).fill(phoneNumberId);
    await confirmDisable.click();
    await expect(manage.getByText("This connection is disabled")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      page
        .getByRole("listitem")
        .filter({ hasText: phoneNumberId })
        .getByText("Disabled", { exact: true }),
    ).toBeVisible();

    // Agent tab lists the routed number and links back to manage it.
    await page.goto(localized(routes.agents.index));
    const agentLink = page.getByRole("link", { name: /Channels Bot/ }).first();
    await expect(agentLink).toBeVisible();
    await agentLink.click();
    // The last tab opens the agent’s deployment page.
    await page
      .getByRole("navigation", { name: "Agent sections" })
      .getByRole("link", { name: "Deploy", exact: true })
      .click();
    await expect(page).toHaveURL(/\/deploy$/);
    // Deploy is a stepper: pick WhatsApp to see its connected numbers.
    await page.getByRole("radio", { name: /WhatsApp/ }).click();
    await expect(page.getByText(phoneNumberId)).toBeVisible();

    expect(health.errors).toEqual([]);
  } finally {
    await deleteOrganization(page, slug);
  }
});

test("simulator sends a fake inbound message when the API reports it available", async ({
  page,
}) => {
  test.skip(!isWhatsAppConnectOn, "WhatsApp connect is off (#849)");
  test.setTimeout(120_000);
  const runId = Date.now().toString(36);
  const dashboard = new DashboardPage(page);

  await dashboard.goto();
  await dashboard.waitForReady();
  const slug = await dashboard.createOrganization(`E2E Simulator ${runId}`);
  const origin = new URL(page.url()).origin;
  const orgId = await organizationId(page, slug);
  const routes = pathsConfig.dashboard.organization(slug);

  try {
    const probe = await page.request.get(
      `/api/organizations/${orgId}/whatsapp/connections`,
    );
    expect(probe.ok()).toBe(true);
    const { simulatorEnabled } = (await probe.json()) as {
      simulatorEnabled: boolean;
    };
    test.skip(
      !simulatorEnabled,
      "WHATSAPP_SIMULATOR_ENABLED is off (or this is a production build)",
    );

    const created = await page.request.post(
      `/api/organizations/${orgId}/agents`,
      {
        data: { name: "Sim Bot", slug: `sim-${runId}` },
        headers: { origin },
      },
    );
    expect(created.status()).toBe(201);
    const { agent } = (await created.json()) as { agent: { id: string } };
    const connection = await page.request.post(
      `/api/organizations/${orgId}/whatsapp/connections`,
      {
        data: {
          agentId: agent.id,
          phoneNumberId: `${Date.now()}${Math.floor(Math.random() * 1e6)}`,
          sandbox: true,
        },
        headers: { origin },
      },
    );
    expect(connection.status()).toBe(201);

    await page.goto(`${localized(routes.channels)}?view=test#channel-whatsapp`);
    await expect(page.getByText("WhatsApp simulator")).toBeVisible();
    await expect(page.getByText("Test tool")).toBeVisible();
    await page.getByLabel("Message").fill("What are your opening hours?");
    await page.getByRole("button", { name: "Send test message" }).click();
    await expect(
      page.getByRole("link", { name: /Open conversation in inbox/ }),
    ).toBeVisible({ timeout: 60_000 });
  } finally {
    await deleteOrganization(page, slug);
  }
});

test("WhatsApp shows as coming soon and cannot be connected while its flag is off", async ({
  page,
}) => {
  test.skip(isWhatsAppConnectOn, "WhatsApp connect is on (#849)");
  test.setTimeout(120_000);
  const health = watchPageHealth(page);
  const runId = Date.now().toString(36);
  const dashboard = new DashboardPage(page);

  await dashboard.goto();
  await dashboard.waitForReady();
  const slug = await dashboard.createOrganization(`E2E Beta ${runId}`);
  const origin = new URL(page.url()).origin;
  const orgId = await organizationId(page, slug);
  const routes = pathsConfig.dashboard.organization(slug);

  try {
    for (const { locale, soon, body } of [
      {
        locale: "en",
        soon: "Coming soon",
        body: "Until then, your agent answers on your other channels.",
      },
      {
        locale: "ar",
        soon: "قريبًا",
        body: "حتى ذلك الوقت، يرد وكيلك على قنواتك الأخرى.",
      },
    ]) {
      await page.goto(localized(routes.channels, locale));
      const link = page.locator('a[href="#channel-whatsapp"]');
      await expect(
        page
          .getByRole("listitem")
          .filter({ has: link })
          .getByText(soon, { exact: true }),
      ).toBeVisible();
      await link.click();
      // Its own page first: the list behind it says "soon" several times.
      await expect(page.getByText(body, { exact: false })).toBeVisible();
      await expect(page.getByText(soon, { exact: true })).toBeVisible();
    }
    await expect(
      page.getByRole("link", { name: /Connect WhatsApp|اربط واتساب/ }),
    ).toHaveCount(0);

    // The API refuses to connect a number.
    const connection = await page.request.post(
      `/api/organizations/${orgId}/whatsapp/connections`,
      {
        data: { agentId: "agent", phoneNumberId: "1", sandbox: true },
        headers: { origin },
      },
    );
    expect(connection.status()).toBe(404);
  } finally {
    await deleteOrganization(page, slug);
  }
  expect(health.errors).toEqual([]);
});

for (const locale of ["ar", "en"] as const) {
  test(`${locale} reviewing an outbound message keeps the draft until explicit confirmation`, async ({
    page,
  }, testInfo) => {
    const t = translator(locale);
    const segment = locale === "ar" ? "اشتراكات قريبة من التجديد" : "Renewals";
    const greeting =
      locale === "ar" ? "هل يناسبك أن نتصل بك غدًا؟" : "Can we call tomorrow?";
    const edited =
      locale === "ar"
        ? "هل يناسبك أن نتصل بك يوم الاثنين؟"
        : "Can we call on Monday?";
    await page.setViewportSize({ width: 375, height: 812 });
    // While a list still opens, Playwright tries again and scrolls the option
    // to the middle. A smooth scroll then moves it away under the click (#1222).
    await page.emulateMedia({ reducedMotion: "reduce" });
    const health = watchPageHealth(page);
    await withWorkspace(page, "outreach", async ({ id, routes }) => {
      const requests: unknown[] = [];
      const api = `**/api/organizations/${id}`;
      await page.route(`${api}/contacts/segments`, (route) =>
        route.fulfill({
          json: {
            segments: [
              {
                id: "renewals",
                name: segment,
                updatedAt: "2026-01-01T00:00:00Z",
              },
            ],
          },
        }),
      );
      await page.route(`${api}/contacts?*segmentId=renewals*`, (route) =>
        route.fulfill({
          json: { contacts: [{ id: "one" }, { id: "two" }], nextCursor: null },
        }),
      );
      await page.route(`${api}/channels/telegram/bots`, (route) =>
        route.fulfill({
          json: {
            bots: [{ id: "bot", botUsername: "store", status: "active" }],
          },
        }),
      );
      const name = locale === "ar" ? "مكالمة التجديد" : "Renewal call";
      const goal = locale === "ar" ? "حجز مكالمة" : "Book a call";
      // No real segment, bot or delivery. Capture the final request in the browser.
      await page.route(`${api}/missions`, async (route) => {
        if (route.request().method() === "POST") {
          requests.push(route.request().postDataJSON());
          await route.fulfill({
            status: 201,
            json: { mission: { id: "demo" } },
          });
        } else await route.fulfill({ json: { missions: [] } });
      });
      await page.route(`${api}/missions/demo/contacts*`, (route) =>
        route.fulfill({ json: { contacts: [] } }),
      );
      await page.route(`${api}/missions/demo`, (route) =>
        route.fulfill({
          json: {
            mission: {
              id: "demo",
              name,
              goal,
              status: "running",
              statusReason: null,
              channel: "telegram",
              channelId: "bot",
              connectionId: null,
              templateId: null,
              templateName: null,
              templateLanguage: null,
              parameters: [],
              message: edited,
              segmentId: "renewals",
              segmentName: segment,
              maxAttempts: 3,
              followUpAfterHours: 48,
              approval: "ai_drafts",
              quietHours: { start: 21, end: 9 },
              timezone: "Asia/Riyadh",
              startedAt: "2026-01-02T00:00:00Z",
              completedAt: null,
              createdAt: "2026-01-02T00:00:00Z",
              stats: {
                contacts: 2,
                active: 2,
                awaitingApproval: 0,
                goalReached: 0,
                declined: 0,
                optedOut: 0,
                limitReached: 0,
                stopped: 0,
                skipped: 0,
                messagesSent: 0,
              },
            },
          },
        }),
      );
      await page.goto(localized(routes.missions, locale));
      await page.getByRole("button", { name: t("missions.new") }).click();
      await expect(page).toHaveURL(
        new RegExp(`${localized(routes.newMission, locale)}$`),
        { timeout: 20_000 },
      );

      const next = page.getByRole("button", {
        name: t("missions.steps.continue"),
      });
      const question = (
        step: "goal" | "who" | "message" | "followUps" | "review",
      ) =>
        page.getByRole("heading", {
          level: 2,
          name: t(`missions.steps.${step}.title`),
        });

      await expect(question("goal")).toBeVisible();
      await page
        .getByLabel(t("missions.fields.goal"), { exact: true })
        .fill(goal);
      await page.getByLabel(t("missions.fields.name")).fill(name);
      await next.click();

      await expect(question("who")).toBeFocused();
      const segments = page.getByRole("combobox", {
        name: t("missions.fields.segment"),
      });
      await segments.click();
      await page.getByRole("option", { name: segment }).click();
      await expect(segments).toContainText(segment);
      await next.click();

      await expect(question("message")).toBeFocused();
      const telegram = page.getByRole("radio", {
        name: t("missions.fields.channelOptions.telegram"),
      });
      await telegram.click();
      await expect(telegram).toBeChecked();
      const message = page.getByLabel(t("missions.fields.message"), {
        exact: true,
      });
      await message.fill(greeting);
      await next.click();

      await expect(question("followUps")).toBeFocused();
      await next.click();

      // Everything that was chosen, once more, before anything is sent.
      await expect(question("review")).toBeVisible();
      const answers = page.getByRole("list", {
        name: t("missions.steps.review.title"),
      });
      await expect(answers).toContainText(segment);
      await expect(answers).toContainText("@store");
      await expect(answers).toContainText(greeting);
      await expect(answers).toContainText(
        locale === "ar" ? /9:00\sم/ : /9:00\sPM/,
      );
      await testInfo.attach(`mission-review-${locale}.png`, {
        body: await page.screenshot(),
        contentType: "image/png",
      });
      const scan = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect.soft(scan.violations).toEqual([]);
      await answers
        .getByRole("button", {
          name: `${t("missions.steps.edit")}: ${t("missions.steps.message.label")}`,
        })
        .click();
      await expect(question("message")).toBeFocused();
      await expect(message).toHaveValue(greeting);
      await message.fill(edited);
      // The other answers still stand, so this leads straight back.
      await next.click();
      await expect(question("review")).toBeVisible();
      await expect(answers).toContainText(edited);
      expect(requests).toEqual([]);
      await page.getByRole("button", { name: t("missions.start") }).click();
      await expect(page).toHaveURL(
        new RegExp(`${localized(routes.mission("demo"), locale)}$`),
        { timeout: 20_000 },
      );
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
      expect(requests).toEqual([
        expect.objectContaining({
          channel: "telegram",
          channelId: "bot",
          segmentId: "renewals",
          message: edited,
        }),
      ]);
      expect(health.errors).toEqual([]);
    });
  });
}
