import { siteHost } from "../agents/create/site-host";

/** The limits of a workspace name (`createOrganizationSchema`). */
export const BUSINESS_NAME_MIN = 2;
export const BUSINESS_NAME_MAX = 32;
/** From here the field counts, so the limit never comes as a surprise. */
export const BUSINESS_NAME_COUNT_FROM = 28;

/** Many businesses share these hosts: the address does not name one of them. */
const SHARED_HOSTS = [
  "salla.sa",
  "salla.com",
  "zid.sa",
  "zid.store",
  "matjrah.com",
  "myshopify.com",
  "wordpress.com",
  "blogspot.com",
  "wixsite.com",
  "weebly.com",
  "webflow.io",
  "squarespace.com",
  "carrd.co",
  "notion.site",
  "github.io",
  "vercel.app",
  "netlify.app",
  "google.com",
  "business.site",
  "linktr.ee",
  "instagram.com",
  "facebook.com",
  "tiktok.com",
  "snapchat.com",
  "x.com",
  "wa.me",
] as const;

/** "com" in rosecorner.com.sa is part of the ending, not the name. */
const SECOND_LEVEL = new Set([
  "com",
  "net",
  "org",
  "gov",
  "edu",
  "co",
  "ac",
  "sch",
  "med",
  "pub",
]);

/**
 * A first guess at the business name from its address, or "" when the address
 * says nothing about it. The person sees it and can change it.
 */
export function nameFromHost(url: string | null): string {
  if (!url) return "";
  const { hostname } = new URL(url);
  if (hostname.includes("xn--")) return "";
  const isShared = SHARED_HOSTS.some(
    (host) => hostname === host || hostname.endsWith(`.${host}`),
  );
  if (isShared) return "";

  const labels = siteHost(url)
    .replace(/^www\./, "")
    .split(".");
  const last = labels.pop() ?? "";
  const beforeLast = labels.at(-1) ?? "";
  if (labels.length > 1 && last.length === 2 && SECOND_LEVEL.has(beforeLast)) {
    labels.pop();
  }

  const name = (labels.at(-1) ?? "")
    .split("-")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ")
    .slice(0, BUSINESS_NAME_MAX)
    .trim();
  return isBusinessName(name) ? name : "";
}

export function isBusinessName(value: string): boolean {
  const { length } = value.trim();
  return length >= BUSINESS_NAME_MIN && length <= BUSINESS_NAME_MAX;
}
