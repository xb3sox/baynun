import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { isWhatsAppConnectOn } from "../helpers/beta-flags";
import { deleteOrganization } from "../helpers/organization";
import { watchPageHealth } from "../helpers/page-health";
import { translator } from "../helpers/translations";

import type { Request } from "@playwright/test";

/**
 * Issue #77: the new-agent wizard is skippable and resumes after a reload
 * (the step and the agent live in the URL), and Home's setup checklist
 * (#128: five steps, WhatsApp optional) tracks what was skipped and links
 * back into the wizard.
 */

const t = translator("en");

test("the wizard skips knowledge, resumes after a reload, and Home tracks it", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const health = watchPageHealth(page);
  await page.goto(localized("/"));
  const runId = Date.now().toString(36) + Math.floor(Math.random() * 1e3);
  const slug = `e2e-wizard-${runId}`;
  const origin = new URL(page.url()).origin;
  const created = await page.request.post("/api/auth/organization/create", {
    data: { name: `E2E Wizard ${runId}`, slug },
    headers: { origin },
  });
  expect(
    created.ok(),
    `create organization: ${created.status()} ${await created.text()}`,
  ).toBe(true);
  const routes = pathsConfig.dashboard.organization(slug);
  const heading = (key: string) =>
    page.getByRole("heading", { name: t(key), exact: true });

  try {
    // ── Create the agent. A name typed before hydration is reset, so fill
    // and submit again until a create request goes out (never a second). ──
    await page.goto(localized(routes.agents.new));
    let hasCreateRequest = false;
    const onCreateRequest = (request: Request) => {
      if (
        request.method() === "POST" &&
        /^\/api\/organizations\/[^/]+\/agents$/.test(
          new URL(request.url()).pathname,
        )
      ) {
        hasCreateRequest = true;
      }
    };
    page.on("request", onCreateRequest);
    await expect(async () => {
      if (!hasCreateRequest) {
        const name = page.getByLabel(t("agents.nameLabel"));
        await name.clear({ timeout: 2_000 });
        await name.fill("Wizard Bot", { timeout: 2_000 });
        await page
          .getByRole("button", { name: t("agents.create.start.submit") })
          .click({ timeout: 2_000 });
      }
      await expect(page).toHaveURL(/[?&]step=knowledge\b/, { timeout: 5_000 });
    }).toPass({ timeout: 30_000 });
    page.off("request", onCreateRequest);
    const agentId = new URL(page.url()).searchParams.get("agent") ?? "";
    expect(agentId).toBeTruthy();
    const agentInUrl = () => new URL(page.url()).searchParams.get("agent");

    // ── A reload resumes the knowledge step for the same agent. ──
    await page.reload();
    await expect(heading("agents.create.knowledge.title")).toBeVisible();
    expect(agentInUrl()).toBe(agentId);

    // ── Skip knowledge: on to the test step, and a reload stays there. A
    // click before hydration is lost, so click again until the step changes. ──
    const isPreview = () => /[?&]step=preview\b/.test(page.url());
    await expect(async () => {
      if (!isPreview()) {
        await page
          .getByRole("button", { name: t("agents.create.knowledge.skip") })
          .click({ timeout: 2_000 });
      }
      await expect(page).toHaveURL(/[?&]step=preview\b/, { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await expect(heading("agents.create.preview.title")).toBeVisible();
    await page.reload();
    await expect(heading("agents.create.preview.title")).toBeVisible();
    expect(agentInUrl()).toBe(agentId);
    // The skipped step is still one click away in the step list.
    await expect(
      page
        .getByRole("navigation", { name: t("agents.create.steps.label") })
        .getByRole("button", {
          name: new RegExp(t("agents.create.steps.knowledge")),
        }),
    ).toBeEnabled();

    // ── Home: the skipped steps stay open; five steps, WhatsApp optional. ──
    await page.goto(localized(routes.index));
    const setup = page.getByTestId("home-setup");
    await expect(setup).toContainText(
      t("home.setup.progress", { done: 1, total: 5 }),
    );
    const state = (step: string) =>
      setup.locator(`[data-step="${step}"]`).getAttribute("data-state");
    await expect
      .poll(async () =>
        Promise.all(
          [
            "create",
            "knowledge",
            "preview",
            "live",
            "conversation",
            // No WhatsApp step while its beta flag is off (#849).
            ...(isWhatsAppConnectOn ? ["whatsapp"] : []),
          ].map(state),
        ),
      )
      .toEqual([
        "done",
        "needs-knowledge",
        "todo",
        "todo",
        "todo",
        ...(isWhatsAppConnectOn ? ["todo"] : []),
      ]);
    if (isWhatsAppConnectOn) {
      await expect(setup.locator('[data-step="whatsapp"]')).toContainText(
        t("home.setup.optional"),
      );
    } else {
      await expect(setup.locator('[data-step="whatsapp"]')).toHaveCount(0);
    }
    await expect(setup.locator('[data-step="conversation"]')).toContainText(
      t("home.setup.conversation.title"),
    );

    // ── Home's publish link resumes the wizard at its last step. ──
    const resume = setup.locator(
      `[data-step="live"] a[href$="?step=live&agent=${agentId}"]`,
    );
    await expect(resume).toHaveText(t("home.setup.live.action"));
    await resume.click();
    await expect(page).toHaveURL(
      new RegExp(`[?&]step=live&agent=${agentId}\\b`),
    );
    await expect(heading("agents.create.live.title")).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(health.errors).toEqual([]);
  } finally {
    await deleteOrganization(page, slug);
  }
});
