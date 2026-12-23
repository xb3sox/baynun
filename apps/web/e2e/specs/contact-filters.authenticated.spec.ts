import { expect, test } from "@playwright/test";

import { localized } from "../constants";
import { installConsentBannerHandler } from "../helpers/consent";
import { withWorkspace } from "../helpers/workspace";

test("mobile contacts keep active filters across collapse and resize", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await installConsentBannerHandler(page);
  await withWorkspace(page, "filters", async ({ routes }) => {
    await page.goto(localized(routes.contacts.index, "en"));
    const toggle = page.getByRole("button", { name: /^Filters/ });
    const channel = page.locator("#contacts-channel");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    // While the page streams in, a second copy can exist for a moment.
    await expect(channel).toHaveCount(1);
    await expect(channel).toBeHidden();
    await toggle.press("Enter");
    await channel.click();
    await page.getByRole("option").nth(1).click();
    await expect(toggle).toContainText("1");
    const choice = await channel.innerText();
    await toggle.click();
    await expect(channel).toBeHidden();
    await expect(toggle).toContainText("1");
    await page.setViewportSize({ width: 1024, height: 812 });
    await expect(toggle).toBeHidden();
    await expect(channel).toBeVisible();
    await expect(channel).toHaveText(choice, { useInnerText: true });
  });
});
