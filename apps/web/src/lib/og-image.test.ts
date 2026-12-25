import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");

describe("static Arabic Open Graph image", () => {
  it("was rendered from the current Arabic share copy", () => {
    const source = JSON.parse(read("../assets/og/og-ar.source.json")) as {
      brand: string;
      title: string;
    };
    const { product, landing } = JSON.parse(
      read("../../../../packages/i18n/src/translations/ar/marketing.json"),
    ) as {
      product: { title: string };
      landing: { share: { title: string } };
    };

    // Fails when the copy changed: run `node scripts/generate-og-ar.mjs`.
    expect(source).toEqual({
      brand: product.title,
      title: landing.share.title,
    });
  });

  it("is a 1200x630 PNG", () => {
    const png = readFileSync(
      new URL("../assets/og/og-ar.png", import.meta.url),
    );
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
  });
});
