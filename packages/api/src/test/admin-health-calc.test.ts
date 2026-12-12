import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  HEALTH_REASONS,
  HEALTH_SIGNALS,
  HEALTH_WEIGHTS,
  handoverRate,
  healthLevel,
  isoWeek,
  scoreHealth,
  sortByRisk,
} from "../modules/admin/health/calc";

import type { HealthMetrics, HealthRow } from "../modules/admin/health/calc";

/**
 * Issue #586: the customer health score rules, pure (no database). A
 * healthy workspace loses nothing; each signal takes off its points and the
 * contributions always explain the score.
 */
const NOW = new Date("2026-12-10T12:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

const HEALTHY: HealthMetrics = {
  activated: true,
  conversations7d: 40,
  conversationsPrev7d: 38,
  handedOver7d: 4,
  quotaUsed: 1_000,
  quotaLimit: 5_000,
  ownerLastSeenAt: daysAgo(1),
  failedPayments: 0,
};

const points = (metrics: Partial<HealthMetrics>) =>
  Object.fromEntries(
    scoreHealth({ ...HEALTHY, ...metrics }, NOW).contributions.map((entry) => [
      entry.signal,
      { points: entry.points, reason: entry.reason },
    ]),
  );

describe("health score rules (issue #586)", () => {
  it("weights add up to 100 and a healthy workspace scores 100", () => {
    expect(
      Object.values(HEALTH_WEIGHTS).reduce((sum, value) => sum + value, 0),
    ).toBe(100);
    const result = scoreHealth(HEALTHY, NOW);
    expect(result.score).toBe(100);
    expect(result.level).toBe("healthy");
    expect(result.contributions.map((entry) => entry.signal)).toEqual([
      ...HEALTH_SIGNALS,
    ]);
    expect(result.contributions.every((entry) => entry.points === 0)).toBe(
      true,
    );
  });

  it("activation: no cited answer yet takes off its whole weight", () => {
    expect(points({ activated: false }).activation).toEqual({
      points: 20,
      reason: "notActivated",
    });
  });

  it("weekly conversations: none, low, or dropped by half", () => {
    expect(
      points({ conversations7d: 0, handedOver7d: 0 }).conversations,
    ).toEqual({ points: 20, reason: "none" });
    expect(
      points({ conversations7d: 4, conversationsPrev7d: 3, handedOver7d: 0 })
        .conversations,
    ).toEqual({ points: 10, reason: "low" });
    expect(
      points({ conversations7d: 19, conversationsPrev7d: 38 }).conversations,
    ).toEqual({ points: 10, reason: "dropped" });
    // Just above half is not a drop.
    expect(
      points({ conversations7d: 20, conversationsPrev7d: 38 }).conversations,
    ).toEqual({ points: 0, reason: "ok" });
    // A drop from a low base is "low", not "dropped".
    expect(
      points({ conversations7d: 1, conversationsPrev7d: 4, handedOver7d: 0 })
        .conversations,
    ).toEqual({ points: 10, reason: "low" });
  });

  it("handover rate: needs 5 conversations; 25% elevated, 50% high", () => {
    expect(points({ conversations7d: 4, handedOver7d: 4 }).handover).toEqual({
      points: 0,
      reason: "tooFew",
    });
    expect(handoverRate({ ...HEALTHY, conversations7d: 4 })).toBeNull();
    expect(points({ conversations7d: 20, handedOver7d: 4 }).handover).toEqual({
      points: 0,
      reason: "ok",
    });
    expect(points({ conversations7d: 20, handedOver7d: 5 }).handover).toEqual({
      points: 8,
      reason: "elevated",
    });
    expect(points({ conversations7d: 20, handedOver7d: 10 }).handover).toEqual({
      points: 15,
      reason: "high",
    });
  });

  it("quota: 80% near, 100% reached; no limit is fine", () => {
    expect(points({ quotaUsed: 3_999 }).quota).toEqual({
      points: 0,
      reason: "ok",
    });
    expect(points({ quotaUsed: 4_000 }).quota).toEqual({
      points: 5,
      reason: "near",
    });
    expect(points({ quotaUsed: 5_000 }).quota).toEqual({
      points: 10,
      reason: "reached",
    });
    expect(points({ quotaLimit: 0, quotaUsed: 10 }).quota).toEqual({
      points: 0,
      reason: "noLimit",
    });
  });

  it("owner login: over 14 days idle, over 30 days, or unknown", () => {
    expect(points({ ownerLastSeenAt: daysAgo(14) }).ownerLogin).toEqual({
      points: 0,
      reason: "recent",
    });
    expect(points({ ownerLastSeenAt: daysAgo(15) }).ownerLogin).toEqual({
      points: 8,
      reason: "idle",
    });
    expect(points({ ownerLastSeenAt: daysAgo(31) }).ownerLogin).toEqual({
      points: 15,
      reason: "idleLong",
    });
    // No session on record: sign-out deletes it, so it is unknown, not idle.
    expect(points({ ownerLastSeenAt: null }).ownerLogin).toEqual({
      points: 0,
      reason: "unknown",
    });
  });

  it("failed payments take off the whole weight", () => {
    expect(points({ failedPayments: 1 }).payments).toEqual({
      points: 20,
      reason: "failed",
    });
  });

  it("the contributions explain the score; levels at 50 and 75", () => {
    const result = scoreHealth(
      {
        ...HEALTHY,
        activated: false,
        conversations7d: 0,
        conversationsPrev7d: 12,
        handedOver7d: 0,
        quotaUsed: 0,
        ownerLastSeenAt: daysAgo(40),
        failedPayments: 2,
      },
      NOW,
    );
    expect(result.score).toBe(100 - 20 - 20 - 15 - 20);
    expect(
      100 - result.contributions.reduce((sum, entry) => sum + entry.points, 0),
    ).toBe(result.score);
    expect(result.level).toBe("at_risk");
    // Everything at once never goes below zero.
    expect(
      scoreHealth(
        {
          activated: false,
          conversations7d: 10,
          conversationsPrev7d: 30,
          handedOver7d: 10,
          quotaUsed: 9,
          quotaLimit: 9,
          ownerLastSeenAt: null,
          failedPayments: 1,
        },
        NOW,
      ).score,
    ).toBe(100 - 20 - 10 - 15 - 10 - 0 - 20);
    expect(healthLevel(49)).toBe("at_risk");
    expect(healthLevel(50)).toBe("watch");
    expect(healthLevel(74)).toBe("watch");
    expect(healthLevel(75)).toBe("healthy");
  });

  it("sorts riskiest first, then failed payments, then by name", () => {
    const row = (name: string, metrics: Partial<HealthMetrics>): HealthRow => ({
      workspaceId: name,
      name,
      createdAt: NOW,
      metrics: { ...HEALTHY, ...metrics },
      ...scoreHealth({ ...HEALTHY, ...metrics }, NOW),
    });
    const sorted = sortByRisk([
      row("b-healthy", {}),
      row("c-unactivated", { activated: false }),
      row("d-payments", { failedPayments: 1 }),
      row("a-unactivated", { activated: false }),
    ]);
    expect(sorted.map((entry) => entry.name)).toEqual([
      "d-payments",
      "a-unactivated",
      "c-unactivated",
      "b-healthy",
    ]);
  });

  it("names the ISO week (UTC), across year ends", () => {
    expect(isoWeek(new Date("2026-12-10T12:00:00Z"))).toBe("2026-W50");
    expect(isoWeek(new Date("2026-12-31T23:59:59Z"))).toBe("2026-W53");
    expect(isoWeek(new Date("2027-01-03T10:00:00Z"))).toBe("2026-W53");
    expect(isoWeek(new Date("2027-01-04T00:00:00Z"))).toBe("2027-W01");
    expect(isoWeek(new Date("2024-12-30T00:00:00Z"))).toBe("2025-W01");
  });
});

const common = (locale: string) =>
  JSON.parse(
    readFileSync(
      path.join(
        import.meta.dirname,
        `../../../i18n/src/translations/${locale}/common.json`,
      ),
      "utf8",
    ),
  ) as { healthReasons: Record<string, Record<string, string>> };

describe("health reasons copy (issue #586)", () => {
  it.each(["en", "ar"])("%s has a sentence for every reason", (locale) => {
    const { healthReasons } = common(locale);
    for (const signal of HEALTH_SIGNALS) {
      expect(Object.keys(healthReasons[signal] ?? {}).sort()).toEqual(
        [...HEALTH_REASONS[signal]].sort(),
      );
    }
  });

  it("every rule gives a listed reason", () => {
    const seen = new Set<string>();
    const cases: Partial<HealthMetrics>[] = [
      {},
      { activated: false, conversations7d: 0, ownerLastSeenAt: null },
      { conversations7d: 3, conversationsPrev7d: 2, failedPayments: 1 },
      { conversations7d: 10, conversationsPrev7d: 30, handedOver7d: 3 },
      { conversations7d: 10, handedOver7d: 6, quotaUsed: 4_500 },
      { quotaUsed: 6_000, ownerLastSeenAt: daysAgo(20) },
      { quotaLimit: 0, ownerLastSeenAt: daysAgo(45) },
    ];
    for (const metrics of cases) {
      for (const entry of scoreHealth({ ...HEALTHY, ...metrics }, NOW)
        .contributions) {
        expect(HEALTH_REASONS[entry.signal]).toContain(entry.reason);
        seen.add(`${entry.signal}.${entry.reason}`);
      }
    }
    // Every listed reason is reachable.
    expect(seen.size).toBe(
      Object.values(HEALTH_REASONS).reduce((sum, list) => sum + list.length, 0),
    );
  });
});
