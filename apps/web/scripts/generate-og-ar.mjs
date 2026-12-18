/**
 * Renders the Arabic Open Graph image (src/assets/og/og-ar.png).
 *
 * Why static: the dynamic ImageResponse (Satori) joins Arabic letters but
 * lays the words out in the wrong order, so the Arabic card is rendered by a
 * real browser instead and committed. The English card stays dynamic.
 *
 * Run after changing the Arabic hero title or eyebrow (a unit test fails
 * until you do):  node scripts/generate-og-ar.mjs
 */
import { chromium } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
// Inlined: a page without a URL cannot load file: fonts.
const font = (
  await readFile(new URL("src/assets/fonts/IBMPlexSansArabic-Bold.ttf", root))
).toString("base64");
const marketing = JSON.parse(
  await readFile(
    new URL("../../packages/i18n/src/translations/ar/marketing.json", root),
    "utf8",
  ),
);

const brand = marketing.product.title;
// The Arabic horizontal lockup (mark on the right), docs/BRAND.md §1.
const lockup = (
  await readFile(new URL("src/assets/og/lockup-ar.svg", root), "utf8")
).replace(/width="[\d.]+" height="56"/, 'height="72"');
const title = marketing.landing.hero.title;
const eyebrow = marketing.landing.hero.eyebrow;

// Same tokens as src/lib/og-image.tsx (docs/BRAND.md, light theme, sRGB):
// literals here because plain node cannot import the TS constants. Keep in
// sync with BRAND_COLORS (packages/shared/src/constants/brand.ts).
const html = `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>
@font-face { font-family: Plex; font-weight: 700; src: url("data:font/ttf;base64,${font}"); }
* { margin: 0; box-sizing: border-box; }
body { width: 1200px; height: 630px; background: #F7F5F0; color: #141416;
  font-family: Plex; font-weight: 700; border-block-start: 14px solid #2B2788;
  padding: 64px 80px; display: flex; flex-direction: column;
  justify-content: space-between; }
.brand { display: flex; } .brand svg { height: 72px; width: auto; }
h1 { font-size: 76px; line-height: 1.25; max-width: 1000px; font-weight: 700; }
.pill { align-self: flex-start; font-size: 30px; color: #2B2788; background: #ECEBF6;
  border: 2px solid #E2DDD4; border-radius: 999px; padding: 10px 28px; }
</style></head><body>
<div class="brand">${lockup}</div>
<h1>${title}</h1>
<div class="pill">${eyebrow}</div>
</body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(html);
await page.evaluate(() => document.fonts.ready);
const png = await page.screenshot({ type: "png" });
await browser.close();

await writeFile(new URL("src/assets/og/og-ar.png", root), png);
// The unit test compares this with the live translations.
await writeFile(
  new URL("src/assets/og/og-ar.source.json", root),
  `${JSON.stringify(
    {
      brand,
      title,
      eyebrow,
    },
    null,
    2,
  )}\n`,
);
console.log("og-ar.png written");
