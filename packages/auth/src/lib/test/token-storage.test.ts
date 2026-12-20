import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { emailOTP, magicLink } from "better-auth/plugins";
import { describe, expect, it } from "vitest";

import {
  MAGIC_LINK_TOKEN_STORAGE,
  SIGN_IN_OTP_STORAGE,
} from "../token-storage";

const EMAIL = "owner@example.com";
const BASE_URL = "http://localhost:3000";

interface Sent {
  magicLinkToken?: string;
  otp?: string;
}

const setup = () => {
  const tables: Record<string, Record<string, unknown>[]> = {
    user: [],
    session: [],
    account: [],
    verification: [],
  };
  const sent: Sent = {};
  const auth = betterAuth({
    baseURL: BASE_URL,
    secret: "test-secret-test-secret-test-secret",
    database: memoryAdapter(tables),
    rateLimit: { enabled: false },
    plugins: [
      magicLink({
        storeToken: MAGIC_LINK_TOKEN_STORAGE,
        sendMagicLink: async ({ token }) => {
          sent.magicLinkToken = token;
        },
      }),
      emailOTP({
        storeOTP: SIGN_IN_OTP_STORAGE,
        sendVerificationOTP: async ({ otp }) => {
          sent.otp = otp;
        },
      }),
    ],
  });
  const stored = () => JSON.stringify(tables.verification);
  return { auth, sent, stored };
};

describe("sign-in token storage (issue #908)", () => {
  it("keeps the emailed magic-link token out of the database, and the link still signs in", async () => {
    const { auth, sent, stored } = setup();

    await auth.api.signInMagicLink({
      body: { email: EMAIL },
      headers: new Headers(),
    });

    const token = sent.magicLinkToken;
    expect(token).toBeTruthy();
    expect(stored()).not.toBe("[]");
    expect(stored()).not.toContain(token);

    const result = await auth.api.magicLinkVerify({
      query: { token: token ?? "" },
      headers: new Headers(),
    });
    expect(result.user.email).toBe(EMAIL);
  });

  it("keeps the emailed sign-in code out of the database, and the code still signs in", async () => {
    const { auth, sent, stored } = setup();

    await auth.api.sendVerificationOTP({
      body: { email: EMAIL, type: "sign-in" },
    });

    const otp = sent.otp;
    expect(otp).toMatch(/^\d{6}$/);
    expect(stored()).not.toBe("[]");
    expect(stored()).not.toContain(otp);

    const result = await auth.api.signInEmailOTP({
      body: { email: EMAIL, otp: otp ?? "" },
    });
    expect(result.user.email).toBe(EMAIL);
  });
});
