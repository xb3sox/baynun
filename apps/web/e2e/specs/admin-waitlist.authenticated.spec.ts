import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { adminStatePath, localized } from "../constants";
import {
  removeWaitlistEntries,
  seedWaitlistEntries,
} from "../helpers/database";

import type { Locator } from "@playwright/test";

test.use({ storageState: adminStatePath });

/** Whether `content` lies inside its own table cell (to the pixel). */
const staysInCell = (content: Locator) =>
  content.evaluate((element) => {
    const cell = element.closest("td")?.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return !!cell && box.left >= cell.left - 1 && box.right <= cell.right + 1;
  });

test("the waitlist keeps its Invite button and status badge whole", async ({
  page,
}) => {
  const suffix = await seedWaitlistEntries();
  try {
    for (const locale of ["ar", "en"]) {
      for (const width of [390, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(localized(pathsConfig.admin.waitlist.index, locale));
        // React streaming briefly keeps a hidden copy of the page (#S:n).
        const table = page
          .getByTestId("waitlist-table")
          .filter({ visible: true });
        for (const state of ["confirmed", "invited"]) {
          const row = table
            .getByRole("row")
            .filter({ hasText: `e2e-${state}-${suffix}` });
          const button = row.getByRole("button");
          await button.scrollIntoViewIfNeeded();
          const at = `${state} ${locale} ${width}px`;
          await expect(button, at).toBeInViewport({ ratio: 0.99 });
          expect(await staysInCell(button), `button, ${at}`).toBe(true);
          expect(
            await staysInCell(row.locator('[data-slot="badge"]')),
            `badge, ${at}`,
          ).toBe(true);
          await button.click({ trial: true });
        }
        expect(
          await table
            .locator('[data-slot="table-container"]')
            .evaluate((box) => box.scrollWidth - box.clientWidth),
          `sideways scroll, ${locale} ${width}px`,
        ).toBeLessThanOrEqual(0);
      }
    }
  } finally {
    await removeWaitlistEntries(suffix);
  }
});
