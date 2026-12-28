import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { translator } from "../helpers/translations";
import { DashboardPage } from "../pages/dashboard.page";

/**
 * Pre-chat settings (#56): every "Required" box is named after its field,
 * in Arabic and English, so a screen reader can tell them apart.
 */
test("pre-chat Required boxes are named per field in ar and en", async ({
  page,
}) => {
  const runId = Date.now().toString(36);
  const dashboard = new DashboardPage(page);
  await dashboard.goto();
  await dashboard.waitForReady();
  const slug = await dashboard.createOrganization(`E2E Prechat ${runId}`);
  const origin = new URL(page.url()).origin;
  const list = await page.request.get("/api/auth/organization/list");
  const orgId =
    ((await list.json()) as { id: string; slug: string }[]).find(
      (org) => org.slug === slug,
    )?.id ?? "";
  expect(orgId).toBeTruthy();

  try {
    const created = await page.request.post(
      `/api/organizations/${orgId}/agents`,
      {
        data: { name: "Prechat", slug: `prechat-${runId}` },
        headers: { origin },
      },
    );
    expect(created.status()).toBe(201);
    const { agent } = (await created.json()) as { agent: { id: string } };

    for (const locale of ["ar", "en"] as const) {
      const t = translator(locale);
      await page.goto(
        localized(
          pathsConfig.dashboard.organization(slug).agents.deploy(agent.id),
          locale,
        ),
      );
      await page
        .getByRole("switch", { name: t("agents.preChat.enable") })
        .click();
      for (const key of ["name", "email", "phone"]) {
        const required = page.getByRole("checkbox", {
          name: t("agents.preChat.requiredFor", {
            field: t(`agents.preChat.fields.${key}`),
          }),
          exact: true,
        });
        await expect(required).toHaveCount(1);
      }
    }

    // The hosted chat's privacy link opens a page that is published (#910).
    const api = `/api/organizations/${orgId}/agents/${agent.id}`;
    const enabled = await page.request.patch(api, {
      data: {
        preChatForm: {
          enabled: true,
          fields: {
            name: { enabled: false, required: false },
            email: { enabled: true, required: false },
            phone: { enabled: false, required: false },
          },
        },
      },
      headers: { origin },
    });
    expect(enabled.ok()).toBe(true);
    const published = await page.request.post(`${api}/releases`, {
      data: {},
      headers: { origin },
    });
    expect(published.ok()).toBe(true);
    for (const locale of ["ar", "en"] as const) {
      await page.goto(localized(`/chat/${slug}/prechat-${runId}`, locale));
      const link = page.locator("form").getByRole("link", {
        name: translator(locale)("agents.preChat.privacyLink"),
      });
      await expect(link).toHaveAttribute(
        "href",
        localized(
          pathsConfig.marketing.docs.article("privacy-and-data"),
          locale,
        ),
      );
    }
  } finally {
    await page.request
      .post("/api/auth/organization/delete", {
        data: { organizationId: orgId },
        headers: { origin },
      })
      .catch(() => undefined);
  }
});
