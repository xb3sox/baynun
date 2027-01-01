import { expect, test } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { installConsentBannerHandler } from "../helpers/consent";
import { fillPasswordWhenHydrated } from "../helpers/hydration";
import { watchPageHealth } from "../helpers/page-health";

/** Sign-in fields in Arabic: inline errors and left-to-right codes (#92). */

test.beforeEach(async ({ page }) => {
  await installConsentBannerHandler(page);
});

test("ar: a field error is shown inline, in Arabic, and tied to its input", async ({
  page,
}) => {
  const health = watchPageHealth(page);
  const signInRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/auth/sign-in/")) {
      signInRequests.push(request.url());
    }
  });
  await page.goto(localized(pathsConfig.auth.login, "ar"));

  // The password first: once it has hydrated, the form keeps the email too.
  await fillPasswordWhenHydrated(
    page,
    page.locator("#password-login-password"),
    "placeholder-only",
    "إظهار كلمة المرور",
  );
  const email = page.locator("#password-login-email");
  await email.fill("not-an-email");
  await page.locator("#password-login-form button[type='submit']").click();

  // The inline (localized) error, not the browser's own validation bubble.
  const error = page.locator("#password-login-email-error");
  await expect(error).toHaveText("تحقّق من صيغة البريد الإلكتروني.");
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(email).toHaveAccessibleDescription(
    "تحقّق من صيغة البريد الإلكتروني.",
  );
  expect(signInRequests).toEqual([]);

  expect(health.errors).toEqual([]);
});

test("ar: typed two-factor digits keep left-to-right order", async ({
  page,
}) => {
  const health = watchPageHealth(page);
  // Answer the password step with a two-factor challenge. Five digits never
  // complete the code, so nothing is verified.
  await page.route("**/api/auth/sign-in/email", (route) =>
    route.fulfill({ json: { twoFactorRedirect: true } }),
  );
  await page.goto(localized(pathsConfig.auth.login, "ar"));

  // Password first: it waits for hydration. WebKit hydrates later, and an
  // email typed before that was reset, so the form never signed in (#381).
  await fillPasswordWhenHydrated(
    page,
    page.locator("#password-login-password"),
    "placeholder-only",
    "إظهار كلمة المرور",
  );
  await page.locator("#password-login-email").fill("someone@example.com");
  await page.locator("#password-login-form button[type='submit']").click();

  const code = page.getByLabel("الرمز", { exact: true });
  await expect(code).toHaveAttribute("id", "two-factor-totp-code");
  await expect(code).toHaveAttribute("dir", "ltr");
  await expect(code).toHaveAttribute("inputmode", "numeric");

  await code.pressSequentially("12345");
  const slots = await page
    .locator("[data-slot='input-otp-slot']")
    .evaluateAll((els) =>
      els.map((el) => ({
        text: el.textContent ?? "",
        x: el.getBoundingClientRect().x,
      })),
    );
  expect(slots.map((slot) => slot.text).join("")).toBe("12345");
  const xs = slots.map((slot) => slot.x);
  expect(xs).toEqual([...xs].sort((a, b) => a - b));

  expect(health.errors).toEqual([]);
});

test("ar: registration distinguishes missing and invalid values", async ({
  page,
}) => {
  await page.goto(localized(pathsConfig.auth.register, "ar"));
  const password = page.locator("#register-password");
  await fillPasswordWhenHydrated(page, password, "abc", "إظهار كلمة المرور");
  await password.clear();
  const email = page.locator("#register-email");
  const submit = page.locator("#register-form button[type='submit']");
  await submit.click();
  await expect(email).toHaveAccessibleDescription("أدخل بريدك الإلكتروني.");
  await expect(email).toBeFocused();
  await expect(page.locator("#register-password-error")).toHaveText(
    "أدخل كلمة مرور.",
  );
  await email.fill("missing-domain");
  await password.fill("abc");
  await submit.click();
  await expect(email).toHaveAccessibleDescription(
    "تحقّق من صيغة البريد الإلكتروني.",
  );
  await expect(page.locator("#register-password-error")).toHaveText(
    "استخدم 8 أحرف على الأقل.",
  );
});

for (const locale of ["ar", "en"] as const) {
  test(`${locale}: recover from an expired link without exposing the internal error`, async ({
    page,
  }) => {
    const health = watchPageHealth(page);
    await page.goto(
      localized(pathsConfig.auth.error, locale) + "?error=internal_fixture",
    );
    await expect(page.locator("body")).not.toContainText("internal_fixture");
    await expect(
      page
        .locator(`a[href="${localized(pathsConfig.auth.login, locale)}"]`)
        .first(),
    ).toBeVisible();
    await page.goto(localized(pathsConfig.auth.updatePassword, locale));
    await expect(page.locator("#update-password-password")).toHaveCount(0);
    await page
      .locator(
        `a[href="${localized(pathsConfig.auth.forgotPassword, locale)}"]`,
      )
      .first()
      .click();
    await expect(page.locator("#forgot-password-email")).toBeVisible();
    expect(health.errors).toEqual([]);
  });
}

test("correct the reset address without resending to the same inbox", async ({
  page,
}) => {
  const health = watchPageHealth(page);
  let requests = 0;
  await page.route("**/api/auth/request-password-reset*", async (route) => {
    requests++;
    await route.fulfill({ json: { status: true, message: "OK" } });
  });
  await page.goto(localized(pathsConfig.auth.forgotPassword, "en"));
  const email = page.locator("#forgot-password-email");
  const submit = page.locator("#forgot-password-form button[type=submit]");
  // WebKit hydrates later, and React then resets an email typed before that.
  // Retry only until a request is sent, so the count below stays meaningful.
  await expect(async () => {
    if (requests === 0) {
      await email.clear();
      await email.fill("first@example.com");
      await submit.click();
    }
    await expect(
      page.getByText("first@example.com", { exact: true }),
    ).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 20_000 });
  // Nothing to press until the wait is over.
  await expect(page.getByText(/^Resend in \d+ seconds?$/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Resend link" })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Use a different email" }).click();
  await expect(email).toHaveValue("first@example.com");
  await expect(submit).toBeDisabled();
  await email.fill("second@example.com");
  await submit.click();
  await expect(
    page.getByText("second@example.com", { exact: true }),
  ).toBeVisible();
  expect(requests).toBe(2);
  expect(health.errors).toEqual([]);
});

test("Arabic sign-in methods fit a narrow screen and support keyboard selection", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(localized(pathsConfig.auth.login, "ar"));
  const methods = page.getByRole("tablist").getByRole("tab");
  const password = methods.first();
  await expect(password).toHaveAttribute("aria-selected", "true");
  await page.evaluate(() => document.fonts.ready);
  const sizes = await methods.evaluateAll((tabs) =>
    tabs.map((tab) => ({
      height: tab.getBoundingClientRect().height,
      fits:
        tab.scrollWidth <= tab.clientWidth &&
        tab.scrollHeight <= tab.clientHeight,
    })),
  );
  expect(sizes.length).toBeGreaterThan(1);
  for (const { height, fits } of sizes) {
    expect(height).toBeGreaterThanOrEqual(44);
    expect(fits).toBe(true);
  }

  // Let consent and hydration finish before moving focus within the tablist.
  await fillPasswordWhenHydrated(
    page,
    page.locator("#password-login-password"),
    "placeholder-only",
    "إظهار كلمة المرور",
  );
  await password.click();
  await password.press("End");
  await expect(methods.last()).toBeFocused();
  await methods.last().press("Enter");
  await expect(methods.last()).toHaveAttribute("aria-selected", "true");
  await expect(password).toHaveAttribute("aria-selected", "false");
});

for (const [locale, show, hide] of [
  ["ar", "إظهار كلمة المرور", "إخفاء كلمة المرور"],
  ["en", "Show password", "Hide password"],
] as const) {
  test(`${locale}: clearing a visible password masks the next entry`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 680 });
    await page.goto(localized(pathsConfig.auth.login, locale));
    const input = page.locator("#password-login-password");
    const toggle = page.getByRole("button", { name: show, exact: true });
    await fillPasswordWhenHydrated(page, input, "sample", show);
    await expect(toggle).toHaveAttribute(
      "aria-controls",
      "password-login-password",
    );
    await toggle.press("Enter");
    await expect(input).toHaveAttribute("type", "text");
    await expect(
      page.getByRole("button", { name: hide, exact: true }),
    ).toBeVisible();
    await input.clear();
    await expect(toggle).toBeDisabled();
    await input.fill("different");
    await expect(input).toHaveAttribute("type", "password");
    await expect(toggle).toBeEnabled();
  });
}

// Submitted before hydration, a form without a method is a native GET: the
// typed password or email would land in the address, history and logs.
for (const [name, path, formId, email, password] of [
  [
    "sign-in",
    pathsConfig.auth.login,
    "#password-login-form",
    "#password-login-email",
    "#password-login-password",
  ],
  [
    "sign-up",
    pathsConfig.auth.register,
    "#register-form",
    "#register-email",
    "#register-password",
  ],
  [
    "reset request",
    pathsConfig.auth.forgotPassword,
    "#forgot-password-form",
    "#forgot-password-email",
    null,
  ],
] as const) {
  test(`${name}: a submit before hydration keeps typed values out of the address`, async ({
    page,
  }) => {
    // No app scripts: the page stays as the server sent it.
    await page.route("**/_next/static/**/*.js*", (route) => route.abort());
    await page.goto(localized(path, "en"));
    const form = page.locator(formId);
    await form.locator(email).fill("probe@example.com");
    if (password) await form.locator(password).fill("probe-placeholder");
    const submitted = page.waitForResponse((response) =>
      response.request().isNavigationRequest(),
    );
    await form.locator("button[type='submit']").click();
    const response = await submitted;
    expect(response.request().method()).toBe("POST");
    expect(response.url()).not.toContain("probe");
    // The visitor gets the form again, not an error page.
    expect(response.status()).toBeLessThan(400);
    await expect(form).toBeVisible();
  });
}
