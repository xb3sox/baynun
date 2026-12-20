import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  assertPasswordNotBreached,
  BREACHED_PASSWORD_ERROR_CODES,
  BREACHED_PASSWORD_PATHS,
  isPasswordBreached,
} from "../breached-password";

vi.mock("@workspace/shared/logger", () => ({
  logger: {
    warn: vi.fn<() => void>(),
    info: vi.fn<() => void>(),
    error: vi.fn<() => void>(),
    debug: vi.fn<() => void>(),
  },
}));

const sha1 = (value: string) =>
  createHash("sha1").update(value).digest("hex").toUpperCase();

const BREACHED = "password1";
const SAFE = "a-long-unique-passphrase-for-wasil-tests";

/** Range API body: the breached suffix (count 42) plus a padding entry. */
const rangeBody = (password: string, count: number) =>
  [
    `${sha1(password).slice(5)}:${count}`,
    "0000000000000000000000000000000000A:0",
  ].join("\r\n");

const stubFetch = (impl: (url: string) => Promise<Response>) => {
  const fetchMock = vi.fn<(input: string) => Promise<Response>>(impl);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

describe("isPasswordBreached (issue #913)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends only the 5-char SHA-1 prefix to the range API", async () => {
    const fetchMock = stubFetch(
      async () => new Response(rangeBody(BREACHED, 42)),
    );

    await isPasswordBreached(BREACHED);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = fetchMock.mock.calls[0]?.[0];
    expect(url).toBe(
      `https://api.pwnedpasswords.com/range/${sha1(BREACHED).slice(0, 5)}`,
    );
    expect(url).not.toContain(BREACHED);
    expect(url).not.toContain(sha1(BREACHED).slice(5));
  });

  it("flags a password found in the breached list", async () => {
    stubFetch(async () => new Response(rangeBody(BREACHED, 42)));
    await expect(isPasswordBreached(BREACHED)).resolves.toBe(true);
  });

  it("accepts a password that is not in the list", async () => {
    stubFetch(async () => new Response(rangeBody(BREACHED, 42)));
    await expect(isPasswordBreached(SAFE)).resolves.toBe(false);
  });

  it("ignores padding entries with a zero count", async () => {
    stubFetch(async () => new Response(rangeBody(SAFE, 0)));
    await expect(isPasswordBreached(SAFE)).resolves.toBe(false);
  });

  it("fails open when the range API errors", async () => {
    stubFetch(async () => new Response("unavailable", { status: 503 }));
    await expect(isPasswordBreached(BREACHED)).resolves.toBe(false);
  });

  it("fails open when the range API is unreachable or times out", async () => {
    stubFetch(async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    });
    await expect(isPasswordBreached(BREACHED)).resolves.toBe(false);
  });
});

describe("assertPasswordNotBreached (issue #913)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["/sign-up/email", { password: BREACHED }],
    ["/change-password", { currentPassword: SAFE, newPassword: BREACHED }],
    ["/reset-password", { token: "t", newPassword: BREACHED }],
  ])("rejects a breached password on %s", async (path, body) => {
    stubFetch(async () => new Response(rangeBody(BREACHED, 42)));
    await expect(assertPasswordNotBreached(path, body)).rejects.toMatchObject({
      body: { code: "PASSWORD_COMPROMISED" },
    });
  });

  it("accepts a password that is not in the list", async () => {
    stubFetch(async () => new Response(rangeBody(BREACHED, 42)));
    await expect(
      assertPasswordNotBreached("/sign-up/email", { password: SAFE }),
    ).resolves.toBeUndefined();
  });

  it("allows the password when the range API is down", async () => {
    stubFetch(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(
      assertPasswordNotBreached("/change-password", { newPassword: BREACHED }),
    ).resolves.toBeUndefined();
  });

  it("does not call the API for other endpoints", async () => {
    const fetchMock = stubFetch(async () => new Response(""));
    await assertPasswordNotBreached("/sign-in/email", { password: BREACHED });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("breached-password plugin config", () => {
  it("checks sign-up, change-password and reset-password", () => {
    expect(BREACHED_PASSWORD_PATHS).toMatchObject({
      "/sign-up/email": "password",
      "/change-password": "newPassword",
      "/reset-password": "newPassword",
    });
  });

  it("exposes a stable error code", () => {
    expect(BREACHED_PASSWORD_ERROR_CODES.PASSWORD_COMPROMISED.code).toBe(
      "PASSWORD_COMPROMISED",
    );
  });
});
