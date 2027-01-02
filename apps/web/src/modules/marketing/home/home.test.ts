import { describe, expect, it, vi } from "vitest";

import { priceParts } from "./price-parts";
import { hostOf } from "./try-demo";

vi.mock("~/modules/marketing/demo/actions", () => ({
  createDemoAction: vi.fn<() => void>(),
}));

describe("hostOf", () => {
  it.each([
    ["https://www.noor.example/shop?x=1", "noor.example"],
    ["  noor.example  ", "noor.example"],
    ["noor", null],
    ["noor.", null],
    ["10.0.0.1", null],
    ["not a link", null],
  ])("%j shows %j", (typed, host) => {
    expect(hostOf(typed)).toBe(host);
  });
});

describe("priceParts", () => {
  it("writes the riyal after the number in Arabic, before it in English", () => {
    expect(priceParts(14_900, "SAR", "ar")).toMatchObject({
      number: "149",
      unitBefore: null,
    });
    expect(priceParts(14_900, "SAR", "ar").unitAfter).toMatch(/ر\.س$/);
    expect(priceParts(17_135, "SAR", "en")).toEqual({
      number: "171.35",
      unitBefore: "SAR",
      unitAfter: null,
    });
  });

  it("writes dollars as a bare sign, which Arabic text cannot turn around", () => {
    expect(priceParts(1950, "USD", "ar")).toEqual({
      number: "19.50",
      unitBefore: null,
      unitAfter: "$",
    });
    expect(priceParts(3900, "USD", "en")).toEqual({
      number: "39",
      unitBefore: "$",
      unitAfter: null,
    });
  });
});
