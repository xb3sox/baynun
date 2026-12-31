/**
 * How long each account link and code works. The emails say these times
 * (`templates.test.ts` in packages/email), so a change here changes them too.
 */
import { describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";

const HOUR = 60 * 60;

describe("account links and codes", () => {
  it("work as long as their emails say", async () => {
    const { options } = await auth.$context;
    const plugin = (id: string) =>
      options.plugins.find((entry) => entry.id === id);

    expect(options.emailAndPassword?.resetPasswordTokenExpiresIn).toBe(HOUR);
    expect(options.emailVerification?.expiresIn).toBe(HOUR);
    expect(options.user?.deleteUser?.deleteTokenExpiresIn).toBe(24 * HOUR);
    expect(plugin("magic-link")).toMatchObject({
      options: { expiresIn: 5 * 60 },
    });
    expect(plugin("email-otp")).toMatchObject({
      options: { expiresIn: 5 * 60 },
    });
    expect(plugin("organization")).toMatchObject({
      options: { invitationExpiresIn: 48 * HOUR },
    });
  });
});
