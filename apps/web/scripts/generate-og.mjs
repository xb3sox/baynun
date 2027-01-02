/**
 * Draws the site's share pictures, src/assets/og/og-{ar,en}.png.
 *
 * Stored, not drawn on request: `next/og` orders Arabic words wrongly and
 * cannot read the site's own Latin font. A browser does both right.
 *
 * Run after changing the share line (a unit test fails until you do), then
 * look at both pictures:  node scripts/generate-og.mjs
 */
import { chromium } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
/** @type {(path: string, encoding: BufferEncoding) => Promise<string>} */
const read = (path, encoding) => readFile(new URL(path, root), encoding);
// Inlined: a page without a URL cannot load file: fonts.
const font = async (file) =>
  `url("data:font/woff2;base64,${await read(`src/assets/fonts/${file}`, "base64")}")`;

// The logo (docs/BRAND.md §1.1): the mark, and the name as the outlines the
// site itself draws.
const MARK = `<svg viewBox="10 10 80 80" height="60"><path d="M14.2 46A36 36 0 0 1 64 16.9V26h14v20H56V33a18 18 0 0 0-23.5 13Z" fill="#141416"/><path d="M85.8 54A36 36 0 0 1 36 83.1V74H22V54h22v13a18 18 0 0 0 23.5-13Z" fill="#2B2788"/></svg>`;
const wordmark = await read("src/modules/common/wordmark.tsx", "utf8");
const nameOutline = (locale) => {
  const [, viewBox, em, path] = wordmark.match(
    new RegExp(
      `${locale}: \\{\\s*viewBox: "([^"]+)",\\s*em: ([\\d.]+),\\s*path: "([^"]+)"`,
    ),
  );
  return `<svg viewBox="${viewBox}" height="${em * 52}" fill="#141416"><path d="${path}"/></svg>`;
};

// Page and text colours of the light theme (packages/shared/src/constants/brand.ts).
const style = `
@font-face { font-family: Geist; font-weight: 500 600; src: ${await font("Geist-Latin.woff2")}; }
@font-face { font-family: Plex; font-weight: 500; src: ${await font("IBMPlexSansArabic-Medium.woff2")}; }
@font-face { font-family: Plex; font-weight: 700; src: ${await font("IBMPlexSansArabic-Bold.woff2")}; }
* { margin: 0; box-sizing: border-box; }
body { width: 1200px; height: 630px; padding: 76px 80px 72px; background: #FCFCFD;
  display: flex; flex-direction: column; justify-content: space-between; }
.logo { display: flex; align-items: center; gap: 16px; height: 60px; }
h1 { font-family: Geist, Plex; color: #111114; }
h1 span { display: block; font-weight: 500; color: #5F606C; }
:lang(en) h1 { font-size: 80px; line-height: 1.12; font-weight: 600; letter-spacing: -0.035em; }
:lang(en) span { margin-top: 20px; font-size: 54px; line-height: 1.25; letter-spacing: -0.025em; }
:lang(ar) h1 { font-size: 100px; line-height: 1.35; font-weight: 700; }
:lang(ar) span { margin-top: 20px; font-size: 56px; line-height: 1.5; max-width: 14em; }`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
const source = {};
for (const locale of ["ar", "en"]) {
  const { product, landing } = JSON.parse(
    await read(
      `../../packages/i18n/src/translations/${locale}/marketing.json`,
      "utf8",
    ),
  );
  source[locale] = { brand: product.title, title: landing.share.title };
  // What it is, large enough for a chat list, then what it does in grey: two
  // lines, so the colon between them goes and the second starts as a sentence.
  const [what, ...rest] = landing.share.title.split(": ");
  const does = rest.join(": ");
  await page.setContent(`<!doctype html>
<html lang="${locale}" dir="${locale === "ar" ? "rtl" : "ltr"}"><head><meta charset="utf-8"><style>${style}</style></head>
<body><div class="logo">${MARK}${nameOutline(locale)}</div><h1>${what}<span>${does.charAt(0).toUpperCase()}${does.slice(1)}</span></h1></body></html>`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: fileURLToPath(new URL(`src/assets/og/og-${locale}.png`, root)),
  });
}
await browser.close();

// The unit test compares this with the live translations.
await writeFile(
  new URL("src/assets/og/og.source.json", root),
  `${JSON.stringify(source, null, 2)}\n`,
);
console.log("og-ar.png and og-en.png written");
