/**
 * Renders the Arabic Open Graph image (src/assets/og/og-ar.png).
 *
 * Why static: the dynamic ImageResponse (Satori) joins Arabic letters but
 * lays the words out in the wrong order, so the Arabic card is rendered by a
 * real browser instead and committed. The English card stays dynamic.
 *
 * Run after changing the Arabic share line (a unit test fails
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
// The Arabic horizontal lockup (mark on the right), docs/BRAND.md §1.1: the
// mark as vector art, the name as text in the Plex face inlined below.
const lockup = `<svg viewBox="10 10 80 80" height="72"><path d="M14.2 46A36 36 0 0 1 64 16.9V26h14v20H56V33a18 18 0 0 0-23.5 13Z" fill="#141416"/><path d="M85.8 54A36 36 0 0 1 36 83.1V74H22V54h22v13a18 18 0 0 0 23.5-13Z" fill="#2B2788"/></svg><span>بينون</span>`;
const title = marketing.landing.share.title;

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
.brand { display: flex; align-items: center; gap: 20px; font-size: 56px; }
.brand svg { height: 72px; width: auto; }
h1 { font-size: 72px; line-height: 1.4; max-width: 1040px; font-weight: 700; }
</style></head><body>
<div class="brand">${lockup}</div>
<h1>${title}</h1>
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
    },
    null,
    2,
  )}\n`,
);
console.log("og-ar.png written");
