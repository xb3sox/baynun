import { expect, test } from "@playwright/test";

import { localized } from "../constants";
import { installConsentBannerHandler } from "../helpers/consent";
import { translator } from "../helpers/translations";
import { withWorkspace } from "../helpers/workspace";

/** Issue #1083: what applies now, what waits for publish, and the test box. */
test("the behaviour page says when each save takes effect", async ({
  page,
}) => {
  await installConsentBannerHandler(page);
  await withWorkspace(page, "applies", async ({ routes, agentId }) => {
    await page.goto(localized(routes.agents.behaviour(agentId), "en"));
    const now = page.getByRole("region", { name: "Live when saved" });
    const later = page.getByRole("region", { name: "Live when published" });

    // Three sections save to the agent itself; two save to a new version.
    await expect(now.getByRole("heading", { level: 2 })).toHaveText([
      "Conversation",
      "Working hours",
      "After the chat",
    ]);
    await expect(now.getByText("Live when saved", { exact: true })).toHaveCount(
      3,
    );
    await expect(later.getByRole("heading", { level: 2 })).toHaveText([
      "Instructions",
      "Procedures",
    ]);
    await expect(
      later.getByText("Live when published", { exact: true }),
    ).toHaveCount(2);
    // Nothing is changed: no section says that something waits.
    await expect(page.getByText("Needs publishing")).toHaveCount(0);
  });
});

test("the test chat box is on the first screen", async ({ page }) => {
  const t = translator("en");
  await installConsentBannerHandler(page);
  await withWorkspace(page, "box", async ({ routes, agentId }) => {
    for (const [width, height] of [
      [390, 844],
      [1440, 900],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(localized(routes.agents.detail(agentId), "en"));
      const box = page.getByRole("textbox", { name: t("agents.messageLabel") });
      await expect(box).toBeInViewport({ ratio: 1 });
    }
  });
});
