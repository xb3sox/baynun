import { expect, test } from "@playwright/test";

import { localized } from "../constants";
import { installConsentBannerHandler } from "../helpers/consent";
import { withWorkspace } from "../helpers/workspace";

test("agent navigation keeps whole words on narrow phones", async ({
  page,
}) => {
  await installConsentBannerHandler(page);
  await withWorkspace(page, "nav", async ({ routes, agentId }) => {
    await page.goto(localized(routes.agents.behaviour(agentId), "en"));
    const knowledge = page.getByRole("link", {
      name: "Knowledge",
      exact: true,
    });
    await expect(knowledge).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    for (const width of [320, 375, 390]) {
      await page.setViewportSize({ width, height: 844 });
      for (const name of ["Knowledge", "Configure"]) {
        const link = page.getByRole("link", { name, exact: true });
        await expect(link).toBeInViewport();
        const lines = await link.evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getClientRects().length;
        });
        expect(lines).toBe(1);
      }
    }
  });
});
