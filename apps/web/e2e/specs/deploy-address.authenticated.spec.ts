import { expect, test } from "@playwright/test";

import { localized } from "../constants";
import { translator } from "../helpers/translations";
import { withWorkspace } from "../helpers/workspace";

/**
 * The widget is refused on a site whose address is not allowed (#1051): the
 * Deploy page asks for it before the code, and removing one asks first.
 */
for (const locale of ["ar", "en"] as const) {
  test(`${locale}: the site address comes before the code, and removing it asks first`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const t = translator(locale);
    await withWorkspace(page, "address", async ({ routes, agentId }) => {
      await page.goto(localized(routes.agents.deploy(agentId), locale));
      const list = page.getByRole("list", {
        name: t("agents.deploy.stepper.label"),
      });
      // The agent, the member's role and the addresses load on the client.
      await expect(list).toBeVisible({ timeout: 30_000 });
      const steps = list.locator("> li");
      await expect(steps).toHaveCount(3);
      const address = steps.nth(0);
      await expect(address).toHaveAttribute("aria-current", "step");
      await expect(address.getByRole("heading")).toHaveText(
        t("agents.deploy.stepper.allow"),
      );
      await expect(address).toContainText(t("agents.deploy.domainExample"));
      // The code and the check cannot work yet: only their names show.
      const code = steps.nth(1);
      const check = steps.nth(2);
      await expect(code.getByRole("heading")).toHaveText(
        t("agents.deploy.stepper.copy"),
      );
      await expect(check.getByRole("heading")).toHaveText(
        t("agents.deploy.stepper.verify"),
      );
      const platform = code.getByLabel(t("agents.deploy.platform"));
      const again = check.getByRole("button", {
        name: t("agents.deploy.checkAgain"),
      });
      await expect(platform).toHaveCount(0);
      await expect(again).toHaveCount(0);

      const field = address.getByLabel(t("agents.deploy.domainLabel"));
      const add = address.getByRole("button", {
        name: t("agents.deploy.addDomain"),
      });
      await field.fill("not an address");
      await add.click();
      await expect(address.getByRole("alert")).toHaveText(
        t("agents.deploy.domainInvalid"),
      );
      await field.fill("https://www.clinic.example/contact");
      await add.click();
      const saved = address.getByText("www.clinic.example", { exact: true });
      await expect(saved).toBeVisible();
      await expect(address).not.toHaveAttribute("aria-current", "step");
      await expect(code).toHaveAttribute("aria-current", "step");
      await expect(platform).toBeVisible();
      await expect(again).toBeVisible();

      const remove = address.getByRole("listitem").getByRole("button");
      await remove.click();
      const dialog = page.getByRole("dialog", {
        name: "www.clinic.example",
      });
      await expect(dialog).toContainText("www.clinic.example");
      await dialog
        .getByRole("button", { name: translator(locale, "common")("cancel") })
        .click();
      await expect(dialog).toBeHidden();
      await expect(saved).toBeVisible();

      await remove.click();
      await dialog
        .getByRole("button", { name: t("agents.deploy.removeDomainConfirm") })
        .click();
      await expect(saved).toBeHidden();
      await expect(address).toHaveAttribute("aria-current", "step");
      await expect(platform).toHaveCount(0);
    });
  });
}
