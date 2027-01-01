import { expect, test } from "@playwright/test";

import { localized } from "../constants";
import { installConsentBannerHandler } from "../helpers/consent";
import { seedHelpArticle } from "../helpers/database";
import { withWorkspace } from "../helpers/workspace";

test("a visitor reads published help and returns to the same store", async ({
  page,
  browser,
}) => {
  await withWorkspace(page, "reader", async ({ id, agentId, slug }) => {
    const guest = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      viewport: { width: 375, height: 812 },
    });
    try {
      const reader = await guest.newPage();
      await installConsentBannerHandler(reader);
      const path = `/help/${slug}`;
      await seedHelpArticle(
        id,
        agentId,
        "draft",
        "Internal draft",
        "Private policy",
        false,
      );
      for (const [locale, title, body] of [
        [
          "ar",
          "كيف أسترجع طلبي؟",
          "يمكنك طلب الاسترجاع خلال 14 يومًا من استلام طلبك.\n\n## خطوات الاسترجاع\n\n1. افتح تفاصيل الطلب.\n2. اختر المنتجات التي تريد إرجاعها.\n3. حدّد السبب وأرسل الطلب.",
        ],
        [
          "en",
          "How do I return an order?",
          "You can request a return within 14 days of delivery.\n\n## Start a return\n\n1. Open your order.\n2. Select the items to return.\n3. Choose a reason and submit the request.",
        ],
      ] as const) {
        await seedHelpArticle(
          id,
          agentId,
          `returns-${locale}`,
          title,
          body,
          true,
        );
        const index = localized(path, locale);
        await reader.goto(index);
        await expect(reader.getByText("Internal draft")).toHaveCount(0);
        await reader.getByRole("link", { name: title }).click();
        await expect(
          reader.getByRole("heading", { name: title }),
        ).toBeVisible();
        await expect(reader.locator("article")).toContainText("14");
        await reader.locator("main a").first().click();
        await expect(reader).toHaveURL(index);
        const hidden = await reader.goto(index + "/draft");
        expect(hidden?.status()).toBe(404);
        await expect(reader.getByText("Private policy")).toHaveCount(0);
        // An old link leads back to the business, never out to Baynun.
        await expect(reader.locator("main a")).toHaveCount(1);
        await reader.locator("main a").click();
        await expect(reader).toHaveURL(index);
      }
    } finally {
      await guest.close();
    }
  });
});
