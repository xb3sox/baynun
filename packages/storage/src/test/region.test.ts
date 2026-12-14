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

describe("s3 client by region (#659)", () => {
  it("defaults to the ksa client", async () => {
    const { s3 } = await import("../providers/s3/sdk");
    expect(s3()).toBe(s3("ksa"));
  });

  it("fails clearly for a region with no storage", async () => {
    const { s3 } = await import("../providers/s3/sdk");
    expect(() => s3("eu")).toThrow(/region "eu"/);
  });
});
