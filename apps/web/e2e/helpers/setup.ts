import { expect } from "@playwright/test";

import type { translator } from "./translations";
import type { Page } from "@playwright/test";

/**
 * From an open set-up (`/setup` or `/setup/<slug>`) to its second question,
 * for a business without a website. Both questions appear once the page has
 * hydrated, so no press is lost.
 */
export async function answerNoWebsite(
  page: Page,
  t: ReturnType<typeof translator>,
) {
  await expect(
    page.getByRole("heading", { level: 1, name: t("setup.site.title") }),
  ).toBeVisible();
  await page.getByRole("button", { name: t("setup.site.none") }).click();
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: t("agents.create.start.title"),
    }),
  ).toBeFocused();
}
