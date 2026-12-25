import { expect, test } from "@playwright/test";

import { localized } from "../constants";
import { seedContactConversation } from "../helpers/database";
import { withWorkspace } from "../helpers/workspace";

declare global {
  interface Window {
    resizeLoops?: string[];
  }
}

/**
 * A toast is measured from its content. When the content also took its height
 * from the toast, every change of size came back as a second one in the same
 * frame, which browsers report as a page error. Playwright passes that error
 * on in Safari only, so the page listens for it itself.
 */
test("a toast that changes size settles in one step", async ({ page }) => {
  await page.addInitScript(() => {
    window.resizeLoops = [];
    window.addEventListener("error", (event) => {
      if (event.message.includes("ResizeObserver")) {
        window.resizeLoops?.push(event.message);
      }
    });
  });
  await withWorkspace(page, "toast", async ({ id, agentId, routes }) => {
    const name = "Huda Customer";
    const conversationId = await seedContactConversation({
      workspaceId: id,
      agentId,
      name,
      phone: "+966501234567",
      email: "huda@example.com",
    });
    await page.goto(localized(routes.inbox.conversation(conversationId)));
    const title = page.getByRole("heading", { name, level: 2 });
    await title.focus();
    await page.keyboard.press("a");
    const toast = page.locator('[data-slot="toast"]');
    await expect(toast).toBeVisible();
    // Keeps the toast open while its size changes.
    await toast.hover();
    const height = async () => (await toast.boundingBox())?.height ?? 0;
    const before = await height();

    // Larger text, as a reader sets it.
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });

    await expect.poll(height).toBeGreaterThan(before);
    // The toast is as tall as its content, so no text is cut off.
    await expect
      .poll(() =>
        toast
          .locator('[data-slot="toast-content"]')
          .evaluate((content) => content.scrollHeight - content.clientHeight),
      )
      .toBe(0);
    expect(await page.evaluate(() => window.resizeLoops)).toEqual([]);
  });
});
