import { expect } from "@playwright/test";

import { uniqueEmail } from "../constants";
import { LoginPage } from "../pages/login.page";
import { verifyUser } from "./database";

import type { Page } from "@playwright/test";

/** Signs up a person nobody knows yet, with a confirmed email, and signs in. */
export async function signInNewPerson(page: Page, label: string) {
  const email = uniqueEmail(label);
  const password = `E2e-${crypto.randomUUID()}!`;
  const login = new LoginPage(page);

  await login.goto();
  const { origin } = new URL(page.url());
  const signUp = await page.request.post("/api/auth/sign-up/email", {
    data: { name: "E2E New person", email, password },
    headers: { origin },
  });
  expect(signUp.status(), await signUp.text()).toBe(200);
  await verifyUser(email);
  await login.signIn(email, password);
  await expect(page).toHaveURL(/\/en\/setup$/, { timeout: 15_000 });
  return { email, origin };
}
