import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
/**
 * Issue #913: the plugin wired into a real Better Auth instance (memory
 * adapter). The range API is always mocked; no network call is made.
 */
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import { breachedPassword } from "../breached-password";

vi.mock("@workspace/shared/logger", () => ({
  logger: {
    warn: vi.fn<() => void>(),
    info: vi.fn<() => void>(),
    error: vi.fn<() => void>(),
    debug: vi.fn<() => void>(),
  },
}));

const BREACHED = "password1234";
const SAFE = "a-long-unique-passphrase-for-baynun-tests";

const sha1 = (value: string) =>
  createHash("sha1").update(value).digest("hex").toUpperCase();

const createAuth = (enabled: boolean) =>
  betterAuth({
    secret: "test-only-secret-0123456789-0123456789",
    baseURL: "http://localhost:3000",
    database: memoryAdapter({
      user: [],
      session: [],
      account: [],
      verification: [],
    }),
    emailAndPassword: { enabled: true },
    plugins: [breachedPassword({ enabled })],
  });

const stubRangeApi = () => {
  const fetchMock = vi.fn<(input: string) => Promise<Response>>(
    async () => new Response(`${sha1(BREACHED).slice(5)}:42`),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

describe("breachedPassword plugin in Better Auth (issue #913)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("rejects a breached password at sign-up", async () => {
    stubRangeApi();
    await expect(
      createAuth(true).api.signUpEmail({
        body: { email: "pwned@example.com", password: BREACHED, name: "P" },
      }),
    ).rejects.toMatchObject({ body: { code: "PASSWORD_COMPROMISED" } });
  });

  it("accepts a password that is not in the list", async () => {
    stubRangeApi();
    const result = await createAuth(true).api.signUpEmail({
      body: { email: "safe@example.com", password: SAFE, name: "S" },
    });
    expect(result.user.email).toBe("safe@example.com");
  });

  it("checks only after the endpoint's own auth: no session, no API call", async () => {
    const fetchMock = stubRangeApi();
    await expect(
      createAuth(true).api.changePassword({
        body: { currentPassword: SAFE, newPassword: BREACHED },
        headers: new Headers(),
      }),
    ).rejects.toMatchObject({ statusCode: 401 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does nothing when disabled", async () => {
    const fetchMock = stubRangeApi();
    await createAuth(false).api.signUpEmail({
      body: { email: "off@example.com", password: BREACHED, name: "O" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
