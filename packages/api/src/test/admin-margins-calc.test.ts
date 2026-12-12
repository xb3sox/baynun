import { describe, expect, it } from "vitest";

import {
  computeMarginReport,
  DEFAULT_WHATSAPP_FEES_USD,
  marginConfigFromEnv,
  marginPeriod,
  minorToUsd,
  monthBounds,
  parseWhatsAppFees,
} from "../modules/admin/margins/calc";

import type { MarginConfig, MarginInput } from "../modules/admin/margins/calc";

/** Issue #588: AI cost vs revenue arithmetic, no database. */
const config: MarginConfig = {
  alertMarginPercent: 50,
  monthlySpendCapUsd: 10,
  sarPerUsd: 3.75,
  whatsappFeesUsd: { marketing: 0.05, utility: 0.01, authentication: 0.02 },
  minAlertCostUsd: 1,
};

const at = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

const input = (overrides: Partial<MarginInput> = {}): MarginInput => ({
  period: "2031-03",
  workspaces: [
    { id: "ws_a", name: "Alpha" },
    { id: "ws_b", name: "Beta" },
    { id: "ws_c", name: "Gamma" },
  ],
  aiCosts: [],
  whatsapp: [],
  spread: [],
  rates: [],
  cash: [],
  config,
  ...overrides,
});

describe("margin config", () => {
  it("uses the defaults when nothing or garbage is set", () => {
    const fallback = marginConfigFromEnv({});
    expect(fallback).toMatchObject({
      alertMarginPercent: 50,
      monthlySpendCapUsd: null,
      sarPerUsd: 3.75,
      whatsappFeesUsd: DEFAULT_WHATSAPP_FEES_USD,
    });
    expect(
      marginConfigFromEnv({
        AI_MARGIN_ALERT_PERCENT: "150",
        AI_MONTHLY_SPEND_CAP_USD: "-1",
        BILLING_SAR_PER_USD: "abc",
      }),
    ).toMatchObject({
      alertMarginPercent: 50,
      monthlySpendCapUsd: null,
      sarPerUsd: 3.75,
    });
  });

  it("reads set values", () => {
    expect(
      marginConfigFromEnv({
        AI_MARGIN_ALERT_PERCENT: "40",
        AI_MONTHLY_SPEND_CAP_USD: "500",
        BILLING_SAR_PER_USD: "3.7",
        WHATSAPP_TEMPLATE_FEES_USD: "utility=0.02",
      }),
    ).toMatchObject({
      alertMarginPercent: 40,
      monthlySpendCapUsd: 500,
      sarPerUsd: 3.7,
      whatsappFeesUsd: { ...DEFAULT_WHATSAPP_FEES_USD, utility: 0.02 },
    });
  });

  it("falls back to the default fees on a malformed entry", () => {
    expect(parseWhatsAppFees("utility=0.02,service=0.1")).toEqual(
      DEFAULT_WHATSAPP_FEES_USD,
    );
    expect(parseWhatsAppFees("utility=-1")).toEqual(DEFAULT_WHATSAPP_FEES_USD);
  });
});

describe("periods and currency", () => {
  it("bounds a UTC month and names it", () => {
    expect(monthBounds("2031-12")).toEqual({
      start: at("2031-12-01"),
      end: at("2032-01-01"),
    });
    expect(marginPeriod(new Date("2031-03-31T23:59:59Z"))).toBe("2031-03");
  });

  it("converts SAR at the configured rate, USD as is, nothing else", () => {
    expect(minorToUsd(37_500, "SAR", 3.75)).toBe(100);
    expect(minorToUsd(1_000, "usd", 3.75)).toBe(10);
    expect(minorToUsd(1_000, "eur", 3.75)).toBeNull();
  });
});

describe("computeMarginReport", () => {
  it("sums AI cost, WhatsApp fees and revenue into the gross margin", () => {
    const report = computeMarginReport(
      input({
        aiCosts: [
          { workspaceId: "ws_a", costUsd: 1.5 },
          { workspaceId: "ws_a", costUsd: 2.5 },
        ],
        whatsapp: [
          { workspaceId: "ws_a", category: "utility", count: 10 },
          // A deleted template: the marketing rate.
          { workspaceId: "ws_a", category: null, count: 2 },
        ],
        // A March period, fully inside the month: 375 SAR = $100.
        spread: [
          {
            workspaceId: "ws_a",
            amountMinor: 37_500,
            currency: "SAR",
            startsAt: at("2031-03-01"),
            endsAt: at("2031-04-01"),
          },
        ],
        // A top-up paid this month: 75 SAR = $20.
        cash: [{ workspaceId: "ws_a", amountMinor: 7_500, currency: "sar" }],
      }),
    );
    expect(report.rows).toEqual([
      {
        workspaceId: "ws_a",
        name: "Alpha",
        aiCostUsd: 4,
        whatsappMessages: 12,
        whatsappFeesUsd: 0.2,
        revenueUsd: 120,
        grossMarginUsd: 115.8,
        marginPercent: 96.5,
        belowThreshold: false,
      },
    ]);
    expect(report.totals).toEqual({
      aiCostUsd: 4,
      whatsappFeesUsd: 0.2,
      revenueUsd: 120,
      grossMarginUsd: 115.8,
      marginPercent: 96.5,
    });
    expect(report.overSpendCap).toBe(false);
  });

  it("spreads a paid period over its days and a monthly price per day", () => {
    const report = computeMarginReport(
      input({
        aiCosts: [{ workspaceId: "ws_b", costUsd: 0.5 }],
        spread: [
          // A yearly plan paid in January: a share of March only.
          {
            workspaceId: "ws_a",
            amountMinor: 365 * 375,
            currency: "SAR",
            startsAt: at("2031-01-01"),
            endsAt: at("2032-01-01"),
          },
        ],
        rates: [
          // $10 a month, active the last 10 days of March.
          {
            workspaceId: "ws_b",
            monthlyMinor: 1_000,
            currency: "usd",
            activeFrom: at("2031-03-22"),
            activeTo: at("2031-05-01"),
          },
        ],
      }),
    );
    const byId = Object.fromEntries(report.rows.map((r) => [r.workspaceId, r]));
    // 31 March days of a 365-day year paid 365 * 3.75 SAR: $31.
    expect(byId.ws_a!.revenueUsd).toBe(31);
    // 10 of March's 31 days of $10 a month.
    expect(byId.ws_b!.revenueUsd).toBeCloseTo((10 * 10) / 31, 4);
  });

  it("flags low margins, losses without revenue, and ignores noise", () => {
    const report = computeMarginReport(
      input({
        aiCosts: [
          { workspaceId: "ws_a", costUsd: 6 },
          { workspaceId: "ws_b", costUsd: 2 },
          { workspaceId: "ws_c", costUsd: 0.4 },
          // Not a workspace any more: left out.
          { workspaceId: "ws_gone", costUsd: 50 },
        ],
        cash: [{ workspaceId: "ws_a", amountMinor: 1_000, currency: "usd" }],
      }),
    );
    expect(
      report.rows.map((r) => [
        r.workspaceId,
        r.marginPercent,
        r.belowThreshold,
      ]),
    ).toEqual([
      ["ws_b", null, true],
      ["ws_c", null, false],
      ["ws_a", 40, true],
    ]);
    expect(report.totals.aiCostUsd).toBe(8.4);
    expect(report.overSpendCap).toBe(false);
  });

  it("reports the platform cap once total AI spend reaches it", () => {
    const report = computeMarginReport(
      input({ aiCosts: [{ workspaceId: "ws_a", costUsd: 10 }] }),
    );
    expect(report.overSpendCap).toBe(true);
    expect(
      computeMarginReport(
        input({
          aiCosts: [{ workspaceId: "ws_a", costUsd: 10 }],
          config: { ...config, monthlySpendCapUsd: null },
        }),
      ).overSpendCap,
    ).toBe(false);
  });

  it("leaves unconvertible revenue out and names its currency", () => {
    const report = computeMarginReport(
      input({
        cash: [{ workspaceId: "ws_a", amountMinor: 5_000, currency: "EUR" }],
      }),
    );
    expect(report.rows).toEqual([]);
    expect(report.unconvertedCurrencies).toEqual(["eur"]);
  });
});

describe("computeMarginReport review fixes (#588)", () => {
  it("counts a monthly price in full over a whole short month", () => {
    const report = computeMarginReport(
      input({
        period: "2031-02",
        rates: [
          {
            workspaceId: "ws_a",
            monthlyMinor: 1_000,
            currency: "usd",
            activeFrom: at("2031-01-15"),
            activeTo: at("2031-04-15"),
          },
        ],
      }),
    );
    expect(report.rows[0]!.revenueUsd).toBe(10);
  });

  it("earns revenue only up to now in the current month, like costs", () => {
    const report = computeMarginReport(
      input({
        now: new Date("2031-03-11T00:00:00.000Z"),
        aiCosts: [{ workspaceId: "ws_a", costUsd: 5 }],
        // A March period, 10 of 31 days elapsed.
        spread: [
          {
            workspaceId: "ws_a",
            amountMinor: 31 * 375,
            currency: "SAR",
            startsAt: at("2031-03-01"),
            endsAt: at("2031-04-01"),
          },
        ],
        rates: [
          {
            workspaceId: "ws_b",
            monthlyMinor: 3_100,
            currency: "usd",
            activeFrom: at("2031-01-01"),
            activeTo: at("2031-06-01"),
          },
        ],
      }),
    );
    const byId = Object.fromEntries(report.rows.map((r) => [r.workspaceId, r]));
    // $31 over 31 days, 10 days so far: $10; cost $5 is half: margin 50%.
    expect(byId.ws_a!.revenueUsd).toBe(10);
    expect(byId.ws_a!.marginPercent).toBe(50);
    // $31 a month, 10 of 31 days: $10.
    expect(byId.ws_b!.revenueUsd).toBe(10);
    // A past month is not clipped.
    expect(
      computeMarginReport(
        input({
          now: new Date("2031-05-01T00:00:00.000Z"),
          spread: [
            {
              workspaceId: "ws_a",
              amountMinor: 31 * 375,
              currency: "SAR",
              startsAt: at("2031-03-01"),
              endsAt: at("2031-04-01"),
            },
          ],
        }),
      ).rows[0]!.revenueUsd,
    ).toBe(31);
  });

  it("totals revenue billed to a reference that is not a workspace", () => {
    const report = computeMarginReport(
      input({
        cash: [
          { workspaceId: "usr_personal", amountMinor: 1_000, currency: "usd" },
          { workspaceId: "ws_a", amountMinor: 500, currency: "usd" },
        ],
      }),
    );
    expect(report.unattributedRevenueUsd).toBe(10);
    expect(report.totals.revenueUsd).toBe(5);
    expect(report.rows.map((r) => r.workspaceId)).toEqual(["ws_a"]);
  });
});
