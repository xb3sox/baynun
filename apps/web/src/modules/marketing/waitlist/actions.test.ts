import { expect, it, vi } from "vitest";

import { joinWaitlistAction } from "./actions";

const { consume, join } = vi.hoisted(() => ({
  consume: vi.fn<() => Promise<boolean>>(),
  join: vi.fn<() => Promise<void>>(),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("@workspace/api/lib/contact-rate-limit", () => ({
  consumeWaitlistLimit: consume,
}));
vi.mock("@workspace/api/waitlist", () => ({
  joinWaitlist: join,
  confirmWaitlist: vi.fn<() => void>(),
  unsubscribeWaitlist: vi.fn<() => void>(),
}));

const REQUEST = {
  email: "noura@shop.test",
  storeUrl: "shop.test",
  platform: "other",
  consent: true,
};

it.each([
  ["en", "Too many tries. Try again in an hour."],
  ["ar", "محاولات كثيرة. حاول مجددًا بعد ساعة."],
])("says how long the limit lasts (%s)", async (locale, error) => {
  consume.mockResolvedValue(false);
  expect(await joinWaitlistAction(REQUEST, locale)).toEqual({ error });
  expect(join).not.toHaveBeenCalled();
});
