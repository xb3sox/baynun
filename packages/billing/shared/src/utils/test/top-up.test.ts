import { describe, expect, it } from "vitest";

import { billingConfigSchema, config } from "../../config";
import { findTopUpPackById, findVariantById } from "../plan";

const parse = (topUpPacks: unknown) =>
  billingConfigSchema.safeParse({ plans: [], topUpPacks }).success;

describe("top-up packs (#412)", () => {
  it("come from the billing config, not code", () => {
    expect(
      config.topUpPacks.map(({ id, credits }) => ({ id, credits })),
    ).toEqual([
      { id: "topup-1000", credits: 1_000 },
      { id: "topup-5000", credits: 5_000 },
    ]);
    for (const pack of config.topUpPacks) {
      expect(findTopUpPackById(pack.id)).toBe(pack);
      expect(Number.isInteger(pack.cost) && pack.cost > 0).toBe(true);
      expect(pack.currency.toUpperCase()).toBe("SAR");
      // A pack is not a plan variant: buying one never changes the plan.
      expect(findVariantById(pack.id)).toBeUndefined();
    }
  });

  it("returns nothing for an unknown id", () => {
    expect(findTopUpPackById("nope")).toBeUndefined();
  });

  it("rejects invalid or duplicate packs", () => {
    expect(parse([{ id: "a", credits: 10, cost: 100, currency: "sar" }])).toBe(
      true,
    );
    expect(parse([{ id: "a", credits: 0, cost: 100, currency: "sar" }])).toBe(
      false,
    );
    expect(parse([{ id: "a", credits: 10, cost: 1.5, currency: "sar" }])).toBe(
      false,
    );
    expect(
      parse([
        { id: "a", credits: 10, cost: 100, currency: "sar" },
        { id: "a", credits: 20, cost: 200, currency: "sar" },
      ]),
    ).toBe(false);
  });
});
