import { expect, test } from "@playwright/test";

import { localized } from "../constants";
import { installConsentBannerHandler } from "../helpers/consent";
import { withWorkspace } from "../helpers/workspace";

/** Issue #1083: what applies now, what waits for publish, and the test box. */
test("the behaviour page says when each save takes effect", async ({
  page,
}) => {
  await installConsentBannerHandler(page);
  await withWorkspace(page, "applies", async ({ routes, agentId }) => {
    await page.goto(localized(routes.agents.behaviour(agentId), "en"));
    const now = page.getByRole("region", { name: "Apply when you save" });
    const later = page.getByRole("region", { name: "Wait for publish" });

    // Six cards save to the agent itself; procedures save to a new version.
    await expect(now.getByRole("heading", { level: 3 })).toHaveCount(6);
    await expect(now.getByText("Live on save", { exact: true })).toHaveCount(6);
    await expect(later.getByRole("heading", { level: 3 })).toHaveCount(1);
    await expect(
      later.getByText("Needs publish", { exact: true }),
    ).toBeVisible();
  });
});

test("the test chat box is on the first screen", async ({ page }) => {
  await installConsentBannerHandler(page);
  await withWorkspace(page, "box", async ({ routes, agentId }) => {
    for (const [width, height] of [
      [390, 844],
      [1440, 900],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(localized(routes.agents.detail(agentId), "en"));
      const box = page.getByRole("textbox", { name: "Playground message" });
      await expect(box).toBeInViewport({ ratio: 1 });
    }
  });
});
