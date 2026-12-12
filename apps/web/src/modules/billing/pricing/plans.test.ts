import { describe, expect, it } from "vitest";

import { PLAN_ENTITLEMENTS } from "@workspace/billing";

import { claims } from "~/config/claims";

import { freeMonthsPerYear, getPricingPlans, priceBreakdown } from "./plans";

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

  it("names the variant checkout sells for each period", () => {
    expect(plans.map((p) => [p.id, p.variantIds])).toEqual([
      ["free", { month: "free-month-sar", year: null }],
      ["starter", { month: "starter-month-sar", year: "starter-year-sar" }],
      ["growth", { month: "growth-month-sar", year: "growth-year-sar" }],
    ]);
  });
});

describe("priceBreakdown (#590)", () => {
  const starter = getPricingPlans().find((p) => p.id === "starter")!;

  it("shows the annual price in SAR with VAT added", () => {
    expect(priceBreakdown(starter.yearly!, false)).toEqual({
      net: 149_000,
      withVat: 171_350,
      founding: null,
    });
    expect(priceBreakdown(starter.monthly, false).withVat).toBe(17_135);
  });

  it("applies the Founding-50 discount to the annual price too", () => {
    const month = priceBreakdown(starter.monthly, true);
    const year = priceBreakdown(starter.yearly!, true);
    expect(month.founding).toBe(7_450);
    expect(year.founding).toBe(74_500);
    expect(year.founding).toBe(month.founding! * 10);
  });

  it("has no founding price for Free", () => {
    expect(priceBreakdown(0, true)).toEqual({
      net: 0,
      withVat: 0,
      founding: null,
    });
  });
});
