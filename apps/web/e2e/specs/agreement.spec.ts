import { expect, test } from "@playwright/test";

import { CURRENT_AGREEMENT } from "@workspace/shared/constants";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import {
  agreementAcceptances,
  forgetAgreement,
  removeUser,
} from "../helpers/database";
import { signInNewPerson } from "../helpers/new-person";
import { deleteOrganization } from "../helpers/organization";
import { answerNoWebsite } from "../helpers/setup";
import { translator } from "../helpers/translations";

const agreement = CURRENT_AGREEMENT!;

/**
 * #1031: a new person accepts the agreement before their first workspace. The
 * seeded test people accepted it already, so this signs up a fresh one.
 */
for (const locale of ["ar", "en"] as const) {
  test(`a new person accepts the agreement once (${locale})`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const t = translator(locale, "organization");
    const dashboard = translator(locale);
    const { email, origin } = await signInNewPerson(
      page,
      `agreement-${locale}`,
    );
    const slugs: string[] = [];

    try {
      // The server refuses on its own, whatever the page shows.
      const refused = await page.request.post("/api/auth/organization/create", {
        data: { name: "E2E Refused", slug: `e2e-refused-${Date.now()}` },
        headers: { origin },
      });
      expect(refused.status()).toBe(403);

      await page.goto(localized(pathsConfig.setup.index, locale));
      await answerNoWebsite(page, dashboard);
      const form = page.getByRole("form", {
        name: dashboard("agents.create.start.title"),
      });
      const box = form.getByRole("checkbox");
      await expect(box).not.toBeChecked();
      const href = await form.getByRole("link").getAttribute("href");
      expect(href).toContain(pathsConfig.marketing.legal(agreement.slug));
      expect((await page.request.get(href!)).status()).toBe(200);

      const submit = form.getByRole("button", {
        name: dashboard("agents.create.start.submit"),
      });
      const businessName = form.getByRole("textbox", {
        name: dashboard("setup.details.businessName"),
      });
      await businessName.fill(`E2E Agreement ${locale}`);
      await submit.click();
      await expect(form.getByRole("alert")).toHaveText(
        translator(locale, "common")("agreement.required"),
      );
      await expect(box).toBeFocused();
      await expect(agreementAcceptances(email)).resolves.toEqual([]);

      // A reload keeps the answers, never the tick.
      await page.reload();
      await expect(businessName).toHaveValue(`E2E Agreement ${locale}`);
      await expect(box).not.toBeChecked();

      // The whole sentence ticks, not only the small box.
      await form.locator('label[for="setup-agreement"]').click();
      await expect(box).toBeChecked();
      await submit.click();
      const workspace = new RegExp(`/${locale}/setup/(e2e-[^/?]+)\\?`);
      await expect(page).toHaveURL(workspace, { timeout: 15_000 });
      slugs.push(workspace.exec(page.url())![1]!);
      await expect(agreementAcceptances(email)).resolves.toEqual([
        agreement.version,
      ]);

      // Not asked again, until there is a version they have not accepted.
      const prompt = page.getByRole("dialog", { name: t("agreement.title") });
      const answer = page.waitForResponse("**/api/user/agreement");
      await page.goto(
        localized(pathsConfig.dashboard.organization(slugs[0]!).index, locale),
      );
      await expect((await answer).json()).resolves.toEqual({ accepted: true });
      await expect(page.locator("#main")).toBeVisible();
      await expect(prompt).toHaveCount(0);
      await forgetAgreement(email);
      await page.reload();
      await expect(prompt).toBeVisible();
      await prompt.getByRole("checkbox").click();
      await prompt.getByRole("button", { name: t("agreement.cta") }).click();
      await expect(prompt).toHaveCount(0);
      await expect(agreementAcceptances(email)).resolves.toEqual([
        agreement.version,
      ]);

      // A second workspace asks only when the agreement is not accepted yet.
      await forgetAgreement(email);
      await page.goto(localized(pathsConfig.dashboard.user.index, locale));
      const dialog = page.getByRole("dialog", { name: t("create.title") });
      const open = page
        .getByRole("main")
        .getByRole("button", { name: t("create.cta") });
      await expect(async () => {
        if (!(await dialog.isVisible())) await open.click();
        await expect(dialog).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 20_000 });
      await expect(dialog.getByRole("checkbox")).not.toBeChecked();
      await dialog.getByRole("textbox").fill(`E2E Second ${locale}`);
      const create = dialog.getByRole("button", { name: t("create.cta") });
      await create.click();
      await expect(dialog.getByRole("alert")).toHaveText(
        translator(locale, "common")("agreement.required"),
      );
      await expect(agreementAcceptances(email)).resolves.toEqual([]);
      await dialog.getByRole("checkbox").click();
      await create.click();
      const second = new RegExp(`/${locale}/dashboard/(e2e-[^/]+)$`);
      await expect(page).toHaveURL(second, { timeout: 15_000 });
      slugs.push(second.exec(page.url())![1]!);
      await expect(agreementAcceptances(email)).resolves.toEqual([
        agreement.version,
      ]);
    } finally {
      for (const slug of slugs) await deleteOrganization(page, slug);
      await removeUser(email);
    }
  });
}
