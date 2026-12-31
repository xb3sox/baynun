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

test("on a phone the page list opens each page and the main tabs stay", async ({
  page,
}) => {
  await installConsentBannerHandler(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await withWorkspace(page, "picker", async ({ routes, agentId }) => {
    await page.goto(localized(routes.agents.behaviour(agentId), "en"));
    const nav = page.getByRole("navigation", { name: "Agent sections" });
    const list = nav.getByRole("combobox", { name: "Agent sections" });
    await expect(list.locator("option:checked")).toHaveText("Behaviour");
    // One entry for every page the agent has.
    await expect(list.locator("option")).toHaveText([
      "Test chat",
      "Test customers",
      "Sources",
      "Unanswered questions",
      "Behaviour",
      "Flows",
      "Actions",
      "General",
      "Install",
      "Appearance",
      "Access",
      "Version history",
    ]);

    // The agent's name scrolls away, the main tabs do not.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(page.getByRole("heading", { level: 1 })).not.toBeInViewport();
    await expect(
      nav.getByRole("link", { name: "Configure", exact: true }),
    ).toBeInViewport();

    await list.selectOption({ label: "General" });
    await expect(page).toHaveURL(
      new RegExp(`${routes.agents.settings(agentId)}$`),
    );

    // Deploy's own pages are in the same list, each with its address.
    await list.selectOption({ label: "Access" });
    await expect(page).toHaveURL(
      new RegExp(`${routes.agents.deploy(agentId)}\\?tab=access$`),
    );
    await expect(list.locator("option:checked")).toHaveText("Access");
  });
});
