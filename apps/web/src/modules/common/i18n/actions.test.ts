import { beforeEach, describe, expect, it, vi } from "vitest";

import { setLocaleCookie } from "./actions";

const mocks = vi.hoisted(() => ({
  setCookie: vi.fn<(name: string, value: string) => void>(),
  getSession: vi.fn<(input: unknown) => Promise<unknown>>(),
  saveUserLocale: vi.fn<(id: string, locale: string) => Promise<void>>(),
}));

vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ set: mocks.setCookie }),
  headers: () => Promise.resolve(new Headers()),
}));
vi.mock("@workspace/auth/server", () => ({
  auth: { api: { getSession: mocks.getSession } },
  saveUserLocale: mocks.saveUserLocale,
}));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: "u1" }, session: {} });
});

describe("the language switch", () => {
  it("keeps the choice on the account of who is signed in", async () => {
    await setLocaleCookie("en");

    expect(mocks.setCookie).toHaveBeenCalledWith("locale", "en");
    expect(mocks.saveUserLocale).toHaveBeenCalledWith("u1", "en");
    // A signed-out session changes nothing.
    expect(mocks.getSession).toHaveBeenCalledWith(
      expect.objectContaining({ query: { disableCookieCache: true } }),
    );
  });

  it("only sets the cookie for a visitor", async () => {
    mocks.getSession.mockResolvedValue(null);
    await setLocaleCookie("ar");

    expect(mocks.setCookie).toHaveBeenCalledWith("locale", "ar");
    expect(mocks.saveUserLocale).not.toHaveBeenCalled();
  });

  it("leaves a customer's language alone when support is signed in as them", async () => {
    mocks.getSession.mockResolvedValue({
      user: { id: "u1" },
      session: { impersonatedBy: "staff" },
    });
    await setLocaleCookie("en");

    expect(mocks.saveUserLocale).not.toHaveBeenCalled();
  });

  it("still switches when the account cannot be read", async () => {
    mocks.getSession.mockRejectedValue(new Error("db down"));
    await expect(setLocaleCookie("en")).resolves.toBeUndefined();
    expect(mocks.setCookie).toHaveBeenCalledWith("locale", "en");
  });
});
