import { describe, expect, it } from "vitest";

import { PLAN_ENTITLEMENTS } from "@workspace/billing";

import { claims } from "~/config/claims";

import { freeMonthsPerYear, getPricingPlans } from "./plans";

import type { Claims } from "~/config/claims";

const starterUnder = (state: Claims) =>
  getPricingPlans(undefined, state).find((p) => p.id === "starter")!;

describe("getPricingPlans", () => {
  const plans = getPricingPlans();

  it("reads Free / Starter / Growth in SAR from the billing config", () => {
    expect(plans.map((p) => [p.id, p.monthly, p.currency])).toEqual([
      ["free", 0, "SAR"],
      ["starter", 14_900, "SAR"],
      ["growth", 44_900, "SAR"],
    ]);
  });

  it("shows the conversation quota and member limit the product enforces", () => {
    expect(plans.map((p) => [p.monthlyConversations, p.members])).toEqual(
      plans.map((p) => [
        PLAN_ENTITLEMENTS[p.id].maxMonthlyConversations,
        PLAN_ENTITLEMENTS[p.id].maxMembers,
      ]),
    );
    expect(plans.map((p) => p.monthlyConversations)).toEqual([50, 500, 2_000]);
  });

  it("lists a claim-backed feature only while its claim holds", () => {
    const off = { ...claims, whatsappLive: false };
    const on = { ...claims, whatsappLive: true };
    expect(starterUnder(off).features).not.toContain("WHATSAPP");
    expect(starterUnder(on).features).toContain("WHATSAPP");
  });

  it("derives the yearly price from the monthly one (2 months free)", () => {
    const starter = plans.find((p) => p.id === "starter")!;
    expect(starter.yearly).toBe(149_000);
    expect(freeMonthsPerYear(starter)).toBe(2);
    const growth = plans.find((p) => p.id === "growth")!;
    expect(growth.yearly).toBe(growth.monthly * 10);
    expect(freeMonthsPerYear(plans[0]!)).toBe(0);
  });
});
