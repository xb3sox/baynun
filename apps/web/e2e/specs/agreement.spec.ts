import { expect, test } from "@playwright/test";

import { CURRENT_AGREEMENT } from "@workspace/shared/constants";

import { pathsConfig } from "~/config/paths";

import { localized, uniqueEmail } from "../constants";
import {
  agreementAcceptances,
  forgetAgreement,
  removeUser,
  verifyUser,
} from "../helpers/database";
import { deleteOrganization } from "../helpers/organization";
import { translator } from "../helpers/translations";
import { LoginPage } from "../pages/login.page";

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
    const email = uniqueEmail(`agreement-${locale}`);
    const password = `E2e-${crypto.randomUUID()}!`;
    const login = new LoginPage(page);
    let slug = "";

    await login.goto();
    const { origin } = new URL(page.url());
    const signUp = await page.request.post("/api/auth/sign-up/email", {
      data: { name: "E2E Agreement", email, password },
      headers: { origin },
    });
    expect(signUp.status(), await signUp.text()).toBe(200);
    try {
      await verifyUser(email);
      await login.signIn(email, password);
      await expect(page).toHaveURL(/\/en\/dashboard/, { timeout: 15_000 });

      // The server refuses on its own, whatever the page shows.
      const refused = await page.request.post("/api/auth/organization/create", {
        data: { name: "E2E Refused", slug: `e2e-refused-${Date.now()}` },
        headers: { origin },
      });
      expect(refused.status()).toBe(403);

      await page.goto(localized(pathsConfig.dashboard.user.index, locale));
      const dialog = page.getByRole("dialog", { name: t("create.title") });
      const open = page
        .getByRole("main")
        .getByRole("button", { name: t("create.cta") });
      await expect(async () => {
        if (!(await dialog.isVisible())) await open.click();
        await expect(dialog).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 20_000 });

      const box = dialog.getByRole("checkbox");
      await expect(box).not.toBeChecked();
      const href = await dialog.getByRole("link").getAttribute("href");
      expect(href).toContain(pathsConfig.marketing.legal(agreement.slug));
      expect((await page.request.get(href!)).status()).toBe(200);

      const submit = dialog.getByRole("button", { name: t("create.cta") });
      await dialog.getByRole("textbox").fill(`E2E Agreement ${locale}`);
      await submit.click();
      await expect(dialog.getByRole("alert")).toHaveText(
        translator(locale, "common")("agreement.required"),
      );
      await expect(box).toBeFocused();
      await expect(agreementAcceptances(email)).resolves.toEqual([]);

      await box.click();
      await submit.click();
      const workspace = new RegExp(`/${locale}/dashboard/(e2e-[^/]+)$`);
      await expect(page).toHaveURL(workspace, { timeout: 15_000 });
      slug = workspace.exec(page.url())![1]!;
      await expect(agreementAcceptances(email)).resolves.toEqual([
        agreement.version,
      ]);

      // Not asked again, until there is a version they have not accepted.
      const prompt = page.getByRole("dialog", { name: t("agreement.title") });
      const answer = page.waitForResponse("**/api/user/agreement");
      await page.reload();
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
    } finally {
      if (slug) await deleteOrganization(page, slug);
      await removeUser(email);
    }
  });
}
