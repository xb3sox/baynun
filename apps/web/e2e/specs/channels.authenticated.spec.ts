import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { isWhatsAppConnectOn } from "../helpers/beta-flags";
import { deleteOrganization } from "../helpers/organization";
import { watchPageHealth } from "../helpers/page-health";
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
    await expect(page.getByText("No WhatsApp connection yet")).toBeVisible();
    await expect(
      page.getByText("WhatsApp setup is manual").first(),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Open Deploy tab for Channels Bot" }),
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
    await expect(sheet.getByText("You will not see this again")).toBeVisible();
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
    if (simulatorEnabled) {
      await expect(page.getByText("WhatsApp simulator")).toBeVisible();
    } else {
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

    // Disabling asks for the number typed back; the button stays locked until
    // it matches.
    await manage.getByRole("button", { name: "Disable" }).click();
    const confirm = page.getByRole("dialog", {
      name: "Disable this connection?",
    });
    const confirmDisable = confirm.getByRole("button", { name: "Disable" });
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
    // The agent nav renders its links as buttons. The agent's channels live
    // on its Deploy tab.
    await page
      .getByRole("navigation", { name: "Agent sections" })
      .getByRole("button", { name: "Deploy", exact: true })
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

    await page.goto(localized(routes.channels));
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
        body: "WhatsApp is coming soon.",
      },
      { locale: "ar", soon: "قريبًا", body: "واتساب قريبًا." },
    ]) {
      await page.goto(localized(routes.channels, locale));
      await expect(page.getByText(soon, { exact: true })).toBeVisible();
      await expect(page.getByText(body, { exact: false })).toBeVisible();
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
