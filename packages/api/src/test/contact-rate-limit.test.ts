import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  CONTACT_FORM_GLOBAL_LIMIT_PER_HOUR,
  CONTACT_FORM_IP_LIMIT_PER_HOUR,
  consumeContactFormLimit,
  consumeWaitlistLimit,
  consumeWaitlistUnsubscribeLimit,
  WAITLIST_IP_LIMIT_PER_HOUR,
  WAITLIST_UNSUBSCRIBE_IP_LIMIT_PER_HOUR,
} from "../lib/contact-rate-limit";
import {
  memoryRateLimitStore,
  resetRateLimiterStore,
  setRateLimitStoreForTest,
  setTrustedProxyProviderForTest,
} from "../modules/abuse/rate-limiter";

import type { RateLimitStore } from "../modules/abuse/rate-limiter";

const from = (ip: string) => new Headers({ "x-forwarded-for": ip });

describe("consumeContactFormLimit", () => {
  beforeEach(() => {
    resetRateLimiterStore();
    setRateLimitStoreForTest(memoryRateLimitStore);
    setTrustedProxyProviderForTest("forwarded");
  });

  afterEach(() => {
    setRateLimitStoreForTest(null);
    setTrustedProxyProviderForTest(null);
    resetRateLimiterStore();
  });

  it("allows a sender up to the hourly limit, then refuses", async () => {
    const now = 1_000_000;
    for (let i = 0; i < CONTACT_FORM_IP_LIMIT_PER_HOUR; i++) {
      expect(await consumeContactFormLimit(from("203.0.113.7"), now)).toBe(
        true,
      );
    }
    expect(await consumeContactFormLimit(from("203.0.113.7"), now)).toBe(false);
    // Another sender is unaffected.
    expect(await consumeContactFormLimit(from("203.0.113.8"), now)).toBe(true);
  });

  it("counts waitlist signups apart from contact messages (#582)", async () => {
    const now = 3_000_000;
    for (let i = 0; i < CONTACT_FORM_IP_LIMIT_PER_HOUR; i++) {
      await consumeContactFormLimit(from("203.0.113.20"), now);
    }
    for (let i = 0; i < WAITLIST_IP_LIMIT_PER_HOUR; i++) {
      expect(await consumeWaitlistLimit(from("203.0.113.20"), now)).toBe(true);
    }
    expect(await consumeWaitlistLimit(from("203.0.113.20"), now)).toBe(false);
  });

  it("counts one-click unsubscribes in a bucket of their own (#640)", async () => {
    const now = 4_000_000;
    for (let i = 0; i < WAITLIST_IP_LIMIT_PER_HOUR; i++) {
      await consumeWaitlistLimit(from("203.0.113.30"), now);
    }
    // Mail providers post from shared IPs, so this limit is higher.
    expect(WAITLIST_UNSUBSCRIBE_IP_LIMIT_PER_HOUR).toBeGreaterThan(
      WAITLIST_IP_LIMIT_PER_HOUR,
    );
    for (let i = 0; i < WAITLIST_UNSUBSCRIBE_IP_LIMIT_PER_HOUR; i++) {
      expect(
        await consumeWaitlistUnsubscribeLimit(from("203.0.113.30"), now),
      ).toBe(true);
    }
    expect(
      await consumeWaitlistUnsubscribeLimit(from("203.0.113.30"), now),
    ).toBe(false);
  });

  it("counts bad one-click tokens per IPv6 /64 (#640)", async () => {
    const now = 5_000_000;
    for (let i = 0; i < WAITLIST_UNSUBSCRIBE_IP_LIMIT_PER_HOUR; i++) {
      expect(
        await consumeWaitlistUnsubscribeLimit(
          from(`2001:db8:1:2::${(i + 1).toString(16)}`),
          now,
        ),
      ).toBe(true);
    }
    // Another address in the same /64 shares the bucket.
    expect(
      await consumeWaitlistUnsubscribeLimit(from("2001:db8:1:2:ffff::1"), now),
    ).toBe(false);
    // Another /64 does not.
    expect(
      await consumeWaitlistUnsubscribeLimit(from("2001:db8:1:3::1"), now),
    ).toBe(true);
  });

  it("frees the sender after the window passes", async () => {
    const now = 1_000_000;
    for (let i = 0; i < CONTACT_FORM_IP_LIMIT_PER_HOUR; i++) {
      await consumeContactFormLimit(from("203.0.113.9"), now);
    }
    expect(
      await consumeContactFormLimit(
        from("203.0.113.9"),
        now + 60 * 60 * 1000 + 1,
      ),
    ).toBe(true);
  });

  it("caps all senders together", async () => {
    const now = 2_000_000;
    for (let i = 0; i < CONTACT_FORM_GLOBAL_LIMIT_PER_HOUR; i++) {
      expect(
        await consumeContactFormLimit(from(`198.51.100.${i % 250}`), now),
      ).toBe(true);
    }
    expect(await consumeContactFormLimit(from("192.0.2.1"), now)).toBe(false);
  });

  it("fails closed when the limiter is unreachable", async () => {
    const broken: RateLimitStore = {
      consume: () => Promise.reject(new Error("db down")),
    };
    setRateLimitStoreForTest(broken);
    expect(await consumeContactFormLimit(from("203.0.113.10"))).toBe(false);
  });
});
