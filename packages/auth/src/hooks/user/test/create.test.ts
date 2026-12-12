import { beforeEach, describe, expect, it, vi } from "vitest";

import { ATTRIBUTION_COOKIE, encodeFirstTouch } from "../../../lib/attribution";
import { recordSignupSource } from "../create";

const { save } = vi.hoisted(() => ({
  save: vi.fn<(input: unknown) => Promise<void>>(),
}));

vi.mock("../../../lib/signup-attribution", () => ({
  saveSignupAttribution: save,
}));
vi.mock("@workspace/shared/logger", () => ({
  logger: { error: vi.fn<(...args: unknown[]) => void>() },
}));

const cookie = encodeFirstTouch({ partnerCode: "p1" });

const contextFor = (path: string, body?: unknown) => {
  const setCookie =
    vi.fn<
      (
        name: string,
        value: string,
        options: { maxAge: number; path: string },
      ) => void
    >();
  return {
    setCookie,
    ctx: {
      path,
      body,
      getCookie: (name: string) =>
        name === ATTRIBUTION_COOKIE ? cookie : null,
      setCookie,
    },
  };
};

describe("recordSignupSource (issue #564)", () => {
  beforeEach(() => save.mockReset().mockResolvedValue(undefined));

  it("saves the answer and first visit on email signup, then clears the cookie", async () => {
    const { ctx, setCookie } = contextFor("/sign-up/email", {
      heardFrom: "x",
    });

    await recordSignupSource("user_1", ctx);

    expect(save).toHaveBeenCalledWith({
      userId: "user_1",
      answer: { heardFrom: "x" },
      firstTouch: { partnerCode: "p1" },
    });
    expect(setCookie).toHaveBeenCalledWith(ATTRIBUTION_COOKIE, "", {
      maxAge: 0,
      path: "/",
    });
  });

  it("saves the first visit on a social signup", async () => {
    const { ctx } = contextFor("/callback/google");

    await recordSignupSource("user_1", ctx);

    expect(save).toHaveBeenCalledWith({
      userId: "user_1",
      answer: null,
      firstTouch: { partnerCode: "p1" },
    });
  });

  it("ignores accounts an admin creates, which would carry the admin's cookie", async () => {
    const { ctx, setCookie } = contextFor("/admin/create-user", {
      heardFrom: "x",
    });

    await recordSignupSource("user_1", ctx);

    expect(save).not.toHaveBeenCalled();
    expect(setCookie).not.toHaveBeenCalled();
  });
});
