import { describe, expect, it } from "vitest";

import { PLAN_ENTITLEMENTS, addVat, config } from "@workspace/billing";

import { CLAIM_PATTERNS, claims } from "~/config/claims";

import { buildLlmsTxt, buildPricingManifest } from "./machine-readable";

const input = {
  baseUrl: "https://baynun.example/",
  appName: "Baynun",
  pricesPublished: false,
  paymentsLive: false,
  apiRequestsPerMinute: 30,
};

describe("pricing.json (#591)", () => {
  const manifest = buildPricingManifest(input);

  it("lists every plan in the billing catalog with the limits the API enforces", () => {
    expect(manifest.plans.map((plan) => plan.id)).toEqual(
      config.plans.map((plan) => plan.id),
    );
    for (const plan of manifest.plans) {
      const enforced = PLAN_ENTITLEMENTS[plan.id];
      expect(plan.limits).toMatchObject({
        monthlyConversations: enforced.maxMonthlyConversations,
        members: enforced.maxMembers,
        agents: enforced.maxAgents,
        sourcesPerAgent: enforced.maxSourcesPerAgent,
        monthlyAiReplies: enforced.maxMonthlyMessages,
      });
    }
  });

  it("publishes no prices until payments are live", () => {
    expect(manifest.pricesPublished).toBe(false);
    for (const plan of manifest.plans) expect(plan.price).toBeNull();
  });

  it("lists the catalog's SAR monthly and annual prices once published", () => {
    const live = buildPricingManifest({ ...input, pricesPublished: true });
    expect(live.vatRatePercent).toBe(15);
    // Prices are published before online payment opens (#121).
    expect(live.onlinePayment).toBe(false);
    for (const plan of live.plans) {
      const variants = config.plans.find((p) => p.id === plan.id)?.variants;
      const cost = (interval: string) => {
        const variant = variants?.find(
          (v) => "interval" in v && v.interval === interval,
        );
        return variant && "cost" in variant ? variant.cost : null;
      };
      const month = cost("month") ?? 0;
      const year = cost("year");
      expect(plan.price).toEqual({
        monthly: month / 100,
        monthlyWithVat: addVat(month) / 100,
        yearly: year === null ? null : year / 100,
        yearlyWithVat: year === null ? null : addVat(year) / 100,
        annualMonthsFree: year === null || month === 0 ? 0 : 2,
      });
    }
  });

  it("points at the API, the MCP server and its docs", () => {
    expect(manifest.developer).toEqual({
      openapi: "https://baynun.example/api/v1/openapi.json",
      mcp: "https://baynun.example/api/v1/mcp",
      docs: "https://baynun.example/en/docs/mcp-server",
      requestsPerMinutePerKey: 30,
    });
  });
});

describe("llms.txt (#591)", () => {
  const text = buildLlmsTxt(input);

  it("is an llms.txt: title, summary, then link sections", () => {
    expect(text.startsWith("# Baynun\n\n> ")).toBe(true);
    expect(text).toContain("## Plans and limits");
    expect(text).toContain("(https://baynun.example/pricing.json)");
    expect(text).toContain("https://baynun.example/api/v1/mcp");
  });

  it("lists each plan's limits", () => {
    expect(text).toContain("- Free: 50 conversations a month");
    expect(text).toContain("- Starter: 500 conversations a month");
    expect(text).toContain("100,000 AI replies a month");
    expect(text).toContain("Prices are not published yet");
    expect(text).not.toContain("SAR 149");
  });

  it("lists SAR prices once published, and says online payment isn't open", () => {
    const live = buildLlmsTxt({ ...input, pricesPublished: true });
    expect(live).toContain("Prices in SAR before 15% VAT");
    expect(live).toContain(
      "Online payment isn't open yet: request an invite for the free plan (https://baynun.example/en#waitlist), or contact us to start a paid plan: https://baynun.example/en/contact",
    );
    expect(live).not.toMatch(/pay online/i);
    expect(live).toContain("- Free: free; 50 conversations a month");
    expect(live).toContain(
      "- Starter: SAR 149 a month or SAR 1,490 a year + VAT; 500 conversations",
    );
  });

  it("drops the payment note once payments are live", () => {
    const live = buildLlmsTxt({
      ...input,
      pricesPublished: true,
      paymentsLive: true,
    });
    expect(live).not.toContain("Online payment isn't open yet");
  });
});

describe("order status (#1032)", () => {
  it.skipIf(claims.orderStatusLive)(
    "is on no plan while its claim is off",
    () => {
      const published = { ...input, pricesPublished: true };
      const wording = /order.?(?:status|lookup)/i;
      for (const text of [
        JSON.stringify(buildPricingManifest(published)),
        buildLlmsTxt(published),
      ]) {
        expect(text).not.toMatch(CLAIM_PATTERNS.orderStatusLive);
        expect(text).not.toMatch(wording);
      }
    },
  );
});

describe("appointment wording (#909)", () => {
  it("never says the agent books appointments", () => {
    const published = { ...input, pricesPublished: true };
    const booking = /\bbook(?:s|ed|ing|ings)?\b/i;
    expect(JSON.stringify(buildPricingManifest(published))).not.toMatch(
      booking,
    );
    expect(buildLlmsTxt(published)).not.toMatch(booking);
  });
});
