import { describe, expect, it, vi } from "vitest";

import { getRequestCurrency } from "./currency";

const { country } = vi.hoisted(() => ({
  country: vi.fn<(headers: Headers) => string | null>(() => null),
}));

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));
vi.mock("@workspace/api/lib/client-country", () => ({
  extractClientCountry: country,
}));

describe("getRequestCurrency (#902)", () => {
  it("follows the trusted proxy's country: SAR in SA, USD elsewhere", async () => {
    country.mockReturnValueOnce("SA");
    await expect(getRequestCurrency()).resolves.toBe("sar");
    country.mockReturnValueOnce("GB");
    await expect(getRequestCurrency()).resolves.toBe("usd");
  });

  it("shows SAR when no trusted header names a country", async () => {
    country.mockReturnValueOnce(null);
    await expect(getRequestCurrency()).resolves.toBe("sar");
  });

  it("lets ?currency= override the country", async () => {
    country.mockReturnValueOnce("SA");
    await expect(getRequestCurrency("usd")).resolves.toBe("usd");
    country.mockReturnValueOnce("US");
    await expect(getRequestCurrency(["sar"])).resolves.toBe("sar");
  });
});
