import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { installConsentBannerHandler } from "../helpers/consent";
import { watchPageHealth } from "../helpers/page-health";

/** An invitation link opened by someone who is not signed in. */

const copy = {
  ar: {
    heading: "وصلتك دعوة إلى مساحة عمل",
    expired: "لم تعد هذه الدعوة صالحة",
  },
  en: {
    heading: "You're invited to a workspace",
    expired: "This invitation no longer works",
  },
} as const;

test.beforeEach(async ({ page }) => {
  await installConsentBannerHandler(page);
});

for (const locale of ["ar", "en"] as const) {
  test(`${locale}: an invitation link offers an account or a sign-in, and keeps the way back`, async ({
    page,
  }) => {
    const health = watchPageHealth(page);
    const join = localized(pathsConfig.auth.join, locale);
    // The id does not exist: the page must not say so to a stranger.
    await page.goto(
      `${join}?invitationId=unknown&email=sara%40example.com&inviteToken=token`,
    );

    await expect(
      page.getByRole("heading", { name: copy[locale].heading }),
    ).toBeVisible();
    await expect(
      page.getByText("sara@example.com", { exact: true }),
    ).toBeVisible();

    for (const path of [pathsConfig.auth.register, pathsConfig.auth.login]) {
      const href = await page
        .locator(`a[href^="${localized(path, locale)}?"]`)
        .getAttribute("href");
      const params = new URL(href ?? "", "http://localhost").searchParams;
      expect(Object.fromEntries(params)).toEqual({
        invitationId: "unknown",
        email: "sara@example.com",
        inviteToken: "token",
        // Without the token: it must not travel further than the sign-up.
        redirectTo: `${pathsConfig.auth.join}?invitationId=unknown&email=sara%40example.com`,
      });
    }

    await page
      .locator(`a[href^="${localized(pathsConfig.auth.register, locale)}?"]`)
      .click();
    await expect(page.locator("#register-email")).toHaveValue(
      "sara@example.com",
    );
    expect(health.errors).toEqual([]);
  });

  test(`${locale}: an incomplete invitation link explains itself`, async ({
    page,
  }) => {
    const health = watchPageHealth(page);
    await page.goto(localized(pathsConfig.auth.join, locale));
    await expect(
      page.getByRole("heading", { name: copy[locale].expired }),
    ).toBeVisible();
    await expect(
      page.locator(`a[href="${localized(pathsConfig.auth.login, locale)}"]`),
    ).toBeVisible();
    expect(health.errors).toEqual([]);
  });
}
