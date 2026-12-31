import { describe, expect, it } from "vitest";

import { PLAN_ENTITLEMENTS } from "@workspace/billing";

import { claims } from "~/config/claims";

import {
  freeMonthsPerYear,
  getPricingPlans,
  priceBreakdown,
  resolvePricingCurrency,
} from "./plans";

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

  it("shows the AI reply limit the product enforces (#1160)", () => {
    expect(plans.map((p) => p.monthlyAiReplies)).toEqual(
      plans.map((p) => PLAN_ENTITLEMENTS[p.id].maxMonthlyMessages),
    );
    expect(plans[0]!.monthlyAiReplies).toBe(100);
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

describe("USD prices (#902)", () => {
  const usd = getPricingPlans(undefined, undefined, "usd");

  it("reads Free / Starter / Growth in USD, annual = 10 x monthly", () => {
    expect(usd.map((p) => [p.id, p.monthly, p.yearly, p.currency])).toEqual([
      ["free", 0, null, "USD"],
      ["starter", 3_900, 39_000, "USD"],
      ["growth", 11_900, 119_000, "USD"],
    ]);
    expect(usd.map((p) => p.variantIds)).toEqual([
      { month: "free-month-usd", year: null },
      { month: "starter-month-usd", year: "starter-year-usd" },
      { month: "growth-month-usd", year: "growth-year-usd" },
    ]);
  });

  it("keeps the same quotas and features as SAR", () => {
    const sar = getPricingPlans();
    expect(
      usd.map((p) => [p.id, p.monthlyConversations, p.members, p.features]),
    ).toEqual(
      sar.map((p) => [p.id, p.monthlyConversations, p.members, p.features]),
    );
  });

  it("adds no VAT to USD and keeps the Founding-50 price", () => {
    const starter = usd.find((p) => p.id === "starter")!;
    expect(priceBreakdown(starter.monthly, true, "USD")).toEqual({
      net: 3_900,
      withVat: null,
      founding: 1_950,
    });
    expect(priceBreakdown(starter.yearly!, false, "USD")).toEqual({
      net: 39_000,
      withVat: null,
      founding: null,
    });
  });
});

describe("resolvePricingCurrency (#902)", () => {
  it("shows SAR in Saudi Arabia and USD elsewhere", () => {
    expect(resolvePricingCurrency({ country: "SA" })).toBe("sar");
    expect(resolvePricingCurrency({ country: "US" })).toBe("usd");
    expect(resolvePricingCurrency({ country: null })).toBe("sar");
  });

  it("lets the visitor's manual choice win over the country", () => {
    expect(resolvePricingCurrency({ requested: "usd", country: "SA" })).toBe(
      "usd",
    );
    expect(resolvePricingCurrency({ requested: "SAR", country: "US" })).toBe(
      "sar",
    );
  });

  it("ignores an unknown currency in the URL", () => {
    expect(resolvePricingCurrency({ requested: "eur", country: "US" })).toBe(
      "usd",
    );
    expect(resolvePricingCurrency({ requested: ["usd"], country: "SA" })).toBe(
      "usd",
    );
  });
});
