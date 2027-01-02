import { expect, test } from "@playwright/test";

import { localized } from "../constants";
import { seedContactConversation } from "../helpers/database";
import { tabTo } from "../helpers/keyboard";
import { translator } from "../helpers/translations";
import { withWorkspace } from "../helpers/workspace";
import { MATRIX_LOCALES, MATRIX_VIEWPORTS } from "../routes";

// Core task with the keyboard alone (#142, gate G13): open a conversation in
// the inbox and answer the customer.

const REPLY = "We are open daily from 9 to 5.";

for (const { name, width, height } of MATRIX_VIEWPORTS) {
  for (const { locale } of MATRIX_LOCALES) {
    test(`keyboard only, ${name}px, ${locale}: reply in the inbox`, async ({
      page,
    }) => {
      const t = translator(locale);
      await page.setViewportSize({ width, height });
      await withWorkspace(page, "keys", async ({ id, agentId, routes }) => {
        const conversationId = await seedContactConversation({
          workspaceId: id,
          agentId,
          name: "Huda Customer",
          phone: "+966501234567",
          email: "huda@example.com",
        });
        await page.goto(localized(routes.inbox.index, locale));
        await tabTo(
          page,
          // The row in the list: "Open the longest wait" leads there too.
          page.locator(`a[data-conversation-id="${conversationId}"]`),
          { fromStart: true },
        );
        await page.keyboard.press("Enter");
        // On a phone the thread replaces the list, so focus moves to its title.
        const title = page.getByRole("heading", {
          name: "Huda Customer",
          level: 2,
        });
        await expect(title).toBeVisible();
        if (width < 768) await expect(title).toBeFocused();

        // Not by role: the box is a combobox while saved replies are open.
        const reply = page.getByLabel(t("inbox.composer.replyLabel"), {
          exact: true,
        });
        const box = reply.and(page.locator("textarea"));
        await tabTo(page, box, { fromStart: true });
        await page.keyboard.type(REPLY);
        await tabTo(
          page,
          page.getByRole("button", { name: t("inbox.composer.send") }),
        );
        await page.keyboard.press("Enter");
        await expect(page.getByRole("log").getByText(REPLY)).toBeVisible();
        await expect(box).toHaveValue("");
      });
    });
  }
}
