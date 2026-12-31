import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { localized } from "../constants";
import { installConsentBannerHandler } from "../helpers/consent";
import { fillWhenHydrated } from "../helpers/hydration";
import { watchPageHealth } from "../helpers/page-health";
import { translator } from "../helpers/translations";
import { withWorkspace } from "../helpers/workspace";

import type { Page } from "@playwright/test";

const violations = async (page: Page) =>
  (
    await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze()
  ).violations;

/**
 * Issue #1074: the test chat can run the draft, and a whole earlier version
 * can be restored. The reply is faked here; which version answers is covered
 * by agent-draft-test-chat.test.ts.
 */
for (const locale of ["ar", "en"] as const) {
  test(`${locale} tests the draft and restores an earlier version`, async ({
    page,
  }) => {
    const t = translator(locale);
    const health = watchPageHealth(page);
    await installConsentBannerHandler(page);
    await withWorkspace(page, "draft", async ({ id, routes, agentId }) => {
      const api = `/api/organizations/${id}/agents/${agentId}`;
      const headers = { origin: new URL(page.url()).origin };
      const save = async (systemPrompt: string) => {
        const res = await page.request.patch(api, {
          data: { systemPrompt },
          headers,
        });
        expect(res.status()).toBe(200);
      };
      const asked: unknown[] = [];
      await page.route(`**${api}/chat/stream`, async (route) => {
        asked.push(route.request().postDataJSON());
        const parts = [
          { type: "start" },
          { type: "text-start", id: "1" },
          { type: "text-delta", id: "1", delta: "Hello" },
          { type: "text-end", id: "1" },
          { type: "finish" },
        ];
        await route.fulfill({
          contentType: "text/event-stream",
          headers: { "x-vercel-ai-ui-message-stream": "v1" },
          body: [...parts.map((part) => JSON.stringify(part)), "[DONE]"]
            .map((data) => `data: ${data}\n\n`)
            .join(""),
        });
      });

      await save("First instructions");
      const published = await page.request.post(`${api}/releases`, {
        data: {},
        headers,
      });
      expect(published.status()).toBe(201);

      // Everything is published: there is no draft to test.
      await page.goto(localized(routes.agents.detail(agentId), locale));
      const composer = page.getByRole("textbox", {
        name: t("agents.messageLabel"),
      });
      const send = page.getByRole("button", { name: t("agents.sendMessage") });
      const draft = page.getByRole("switch", { name: t("agents.draftToggle") });
      await expect(
        page.getByRole("switch", { name: t("agents.strictToggle") }),
      ).toBeVisible();
      await expect(draft).toHaveCount(0);

      // The instructions are edited on Behaviour, with the other settings.
      await page.goto(localized(routes.agents.behaviour(agentId), locale));
      const instructions = page.getByRole("textbox", {
        name: t("agents.behaviour.instructions.title"),
      });
      await expect(instructions).toHaveValue("First instructions");
      const saveBar = page.getByRole("button", {
        name: translator(locale, "common")("ui.saveChanges"),
      });
      await expect(saveBar).toHaveCount(0);
      await fillWhenHydrated(
        page,
        instructions,
        "Second instructions",
        saveBar,
      );
      expect.soft(await violations(page)).toEqual([]);
      await saveBar.click();
      await expect(saveBar).toHaveCount(0);
      const saved = await page.request.get(api);
      expect(await saved.json()).toMatchObject({
        latestVersion: { systemPrompt: "Second instructions" },
        publishedVersionNumber: 2,
      });

      await page.goto(localized(routes.agents.detail(agentId), locale));
      await expect(draft).not.toBeChecked();
      await fillWhenHydrated(page, composer, "Hi", send);
      await send.click();
      // The chat only, not the copy announced to screen readers.
      const reply = page
        .locator("[data-slot=message-scroller-content]")
        .getByText("Hello", { exact: true });
      await expect(reply).toBeVisible();
      await expect(
        page.getByText(t("agents.review.testingLive", { number: 2 })),
      ).toBeVisible();
      await draft.click();
      await expect(
        page.getByText(t("agents.review.testingDraft", { number: 3 })),
      ).toBeVisible();
      // A new conversation: one is never answered by two versions.
      await expect(reply).toBeHidden();
      await composer.fill("Hi again");
      await send.click();
      await expect(reply).toBeVisible();
      expect(asked).toHaveLength(2);
      expect(asked[0]).not.toHaveProperty("draft");
      expect(asked[1]).toMatchObject({ draft: true });
      expect.soft(await violations(page)).toEqual([]);

      // The "Test chat" link goes back to live: a new conversation again.
      await page
        .getByRole("link", { name: t("agents.review.testChat"), exact: true })
        .click();
      await expect(draft).not.toBeChecked();
      await expect(reply).toBeHidden();
      await composer.fill("And now");
      await send.click();
      await expect(reply).toBeVisible();
      expect(asked).toHaveLength(3);
      expect(asked[2]).not.toHaveProperty("draft");
      await page.goBack();
      await expect(draft).toBeChecked();
      await expect(reply).toBeHidden();

      await page.goto(localized(routes.agents.releases(agentId), locale));
      await page
        .getByRole("button", {
          name: t("agents.review.restoreLiveLabel", { number: 2 }),
        })
        .click();
      const dialog = page.getByRole("dialog", {
        name: t("agents.review.restoreTitle", { number: 2 }),
      });
      await expect(dialog).toBeVisible();
      expect.soft(await violations(page)).toEqual([]);
      await dialog
        .getByRole("button", { name: t("agents.review.restore") })
        .click();
      await expect(dialog).toBeHidden();
      await expect(
        page.getByText(t("agents.review.version", { number: 4 })),
      ).toBeVisible();
      const detail = await page.request.get(api);
      expect(await detail.json()).toMatchObject({
        latestVersion: { systemPrompt: "First instructions" },
        publishedVersionNumber: 2,
      });
      expect(health.errors).toEqual([]);
    });
  });
}
