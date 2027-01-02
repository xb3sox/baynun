import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { nameLines, renderHostedAgentOgImage, renderOgImage } from "./og-image";

const file = (path: string) => readFileSync(new URL(path, import.meta.url));

const kindAndSize = (png: Buffer) => [
  png.subarray(1, 4).toString(),
  png.readUInt32BE(16),
  png.readUInt32BE(20),
];
const SHARE_PICTURE = ["PNG", 1200, 630];

const bytes = async (response: Response) =>
  Buffer.from(await response.arrayBuffer());

describe.each(["ar", "en"])("stored %s share picture", (locale) => {
  it("was drawn from the current share copy", () => {
    const source = JSON.parse(
      file("../assets/og/og.source.json").toString(),
    ) as Record<string, { brand: string; title: string }>;
    const { product, landing } = JSON.parse(
      file(
        `../../../../packages/i18n/src/translations/${locale}/marketing.json`,
      ).toString(),
    ) as {
      product: { title: string };
      landing: { share: { title: string } };
    };

    // Fails when the copy changed: run `node scripts/generate-og.mjs`.
    expect(source[locale]).toEqual({
      brand: product.title,
      title: landing.share.title,
    });
  });

  it("is what the site serves, 1200x630", async () => {
    const response = await renderOgImage(locale);
    const png = await bytes(response);

    expect(response.headers.get("content-type")).toBe("image/png");
    expect(kindAndSize(png)).toEqual(SHARE_PICTURE);
    expect(png.equals(file(`../assets/og/og-${locale}.png`))).toBe(true);
  });
});

describe("hosted chat share picture", () => {
  it.each([
    ["ar", "وكيل الدعم"],
    ["ar", "دعم Baynun 24"],
    ["ar", "د. سارة الغامدي (الرياض)"],
    ["en", "Support guide"],
    ["en", "a".repeat(100)],
  ])("draws a name (%s, %s)", async (locale, name) => {
    const png = await bytes(await renderHostedAgentOgImage(locale, name));
    expect(kindAndSize(png)).toEqual(SHARE_PICTURE);
  });

  it("falls back to the site's own when the agent is unknown", async () => {
    const png = await bytes(await renderHostedAgentOgImage("ar", undefined));
    expect(png.equals(file("../assets/og/og-ar.png"))).toBe(true);
  });
});

describe("nameLines", () => {
  it("breaks a long name between words", () => {
    expect(nameLines("Support guide 24")).toEqual(["Support guide 24"]);
    expect(nameLines("The Al Reef Oud and Incense Trading House")).toEqual([
      "The Al Reef Oud and",
      "Incense Trading House",
    ]);
    expect(nameLines("a".repeat(100))).toEqual(["a".repeat(100)]);
  });

  it("starts a new line at a dash or bar between two parts", () => {
    expect(nameLines("الدعم - متجر الريف")).toEqual(["الدعم", "متجر الريف"]);
    expect(nameLines("الريف | Al-Reef")).toEqual(["الريف", "Al-Reef"]);
  });
});
