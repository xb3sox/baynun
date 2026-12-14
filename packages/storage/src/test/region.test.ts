import { describe, expect, it } from "vitest";

import { getStorageEndpoint } from "../region";

describe("getStorageEndpoint (#659)", () => {
  it("uses S3_ENDPOINT for ksa", () => {
    expect(getStorageEndpoint("ksa")).toBe(process.env.S3_ENDPOINT);
  });

  it("fails loudly for a region with no storage yet", () => {
    expect(() => getStorageEndpoint("us")).toThrow(/us/);
  });
});
