/**
 * The product's name and domain (#658). User-facing copy lives in the
 * translations (`common:wordmark`, `marketing:product.title`); code that has
 * no translator (manifest, API contract, crawler user agent) reads these.
 */
export const BRAND = {
  name: "Baynun",
  nameAr: "بَيْنُون",
  domain: "baynun.com",
  url: "https://baynun.com",
  appUrl: "https://app.baynun.com",
  salesEmail: "sales@baynun.com",
  supportEmail: "support@baynun.com",
} as const;

/** Browser chrome and share images: the logo indigo and the page colours. */
export const BRAND_COLORS = {
  indigo: "#2B2788",
  paper: "#FCFCFD",
  ink: "#111114",
} as const;
