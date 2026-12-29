import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { watchPageHealth } from "../helpers/page-health";

const cases = [
  { locale: "ar", h1: "وكيل ذكي يردّ على عملائك، ويضع أمامك ما ينتظر متابعتك" },
  {
    locale: "en",
    h1: "Your AI agent replies to customers. You see what needs you.",
  },
] as const;

for (const { locale, h1 } of cases) {
  test(`signed in: /${locale} landing hydrates without errors or reloads`, async ({
    page,
  }) => {
    const health = watchPageHealth(page);
    await page.goto(localized(pathsConfig.index, locale));

    await expect(page.getByRole("heading", { level: 1 })).toHaveText(h1);
    // Signed-in visitors get the dashboard CTA instead of sign-up.
    const hero = page.getByRole("region", { name: h1 });
    await expect(
      hero.getByRole("link", { name: /dashboard|لوحة/i }),
    ).toHaveAttribute(
      "href",
      localized(pathsConfig.dashboard.user.index, locale),
    );

    await page.waitForLoadState("networkidle");
    expect(health.documentLoads()).toBe(1);
    expect(health.errors).toEqual([]);
  });
}
