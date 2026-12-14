import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  memoryRateLimitStore,
  resetRateLimiterStore,
  setRateLimitStoreForTest,
} from "../abuse/rate-limiter";
import {
  DEFAULT_VISITOR_DAILY_CALL_MINUTES,
  reserveVisitorCallMinutes,
  visitorKey,
} from "./visitor-cap";

const DAY = 86_400_000;
const NOW = new Date(Date.UTC(2026, 11, 13, 10));
const WORKSPACE = "ws-visitor-cap";

const reserve = (clientIp: string | null, wanted: number, now = NOW) =>
  reserveVisitorCallMinutes({
    workspaceId: WORKSPACE,
    clientIp,
    wanted,
    now,
    dailyMinutes: 5,
  });

beforeEach(() => {
  resetRateLimiterStore();
  setRateLimitStoreForTest(memoryRateLimitStore);
});

afterEach(() => {
  setRateLimitStoreForTest(null);
  resetRateLimiterStore();
});

describe("per-visitor daily call minutes (#762)", () => {
  it("has a sane default cap", () => {
    expect(DEFAULT_VISITOR_DAILY_CALL_MINUTES).toBeGreaterThan(0);
    expect(DEFAULT_VISITOR_DAILY_CALL_MINUTES).toBeLessThanOrEqual(60);
  });

  it("grants minutes up to the cap, then none", async () => {
    expect(await reserve("203.0.113.7", 2)).toBe(2);
    expect(await reserve("203.0.113.7", 2)).toBe(2);
    // One minute left of five: a partial grant, then nothing.
    expect(await reserve("203.0.113.7", 2)).toBe(1);
    expect(await reserve("203.0.113.7", 2)).toBe(0);
  });

  it("resets the next day", async () => {
    expect(await reserve("203.0.113.7", 5)).toBe(5);
    expect(await reserve("203.0.113.7", 1)).toBe(0);
    const tomorrow = new Date(NOW.getTime() + DAY);
    expect(await reserve("203.0.113.7", 2, tomorrow)).toBe(2);
  });

  it("leaves other visitors and workspaces unaffected", async () => {
    expect(await reserve("203.0.113.7", 5)).toBe(5);
    expect(await reserve("203.0.113.7", 1)).toBe(0);
    expect(await reserve("198.51.100.9", 2)).toBe(2);
    expect(
      await reserveVisitorCallMinutes({
        workspaceId: "ws-other",
        clientIp: "203.0.113.7",
        wanted: 2,
        now: NOW,
        dailyMinutes: 5,
      }),
    ).toBe(2);
  });

  it("keys IPv6 visitors by their /64, so rotating addresses does not reset the cap", async () => {
    expect(visitorKey("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
    expect(visitorKey("2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd")).toBe(
      "2001:db8:1:2::/64",
    );
    expect(visitorKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(visitorKey("203.0.113.7")).toBe("203.0.113.7");
    expect(await reserve("2001:db8:1:2::1", 5)).toBe(5);
    expect(await reserve("2001:db8:1:2:ffff::9", 1)).toBe(0);
    expect(await reserve("2001:db8:1:3::1", 1)).toBe(1);
  });

  it("asks nothing of the store for zero minutes", async () => {
    setRateLimitStoreForTest({
      consume: () => Promise.reject(new Error("store down")),
    });
    expect(await reserve("203.0.113.7", 0)).toBe(0);
  });

  it("fails closed when the store is down", async () => {
    setRateLimitStoreForTest({
      consume: () => Promise.reject(new Error("store down")),
    });
    await expect(reserve("203.0.113.7", 2)).rejects.toMatchObject({
      status: 503,
    });
  });
});
