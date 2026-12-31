import { isSharedHost, ownLabels, siteHost } from "../agents/create/site-host";

/** The limits of a workspace name (`createOrganizationSchema`). */
export const BUSINESS_NAME_MIN = 2;
export const BUSINESS_NAME_MAX = 32;
/** From here the field counts, so the limit never comes as a surprise. */
export const BUSINESS_NAME_COUNT_FROM = 28;

/**
 * A first guess at the business name from its address, or "" when the address
 * says nothing about it. The person sees it and can change it.
 */
export function nameFromHost(url: string | null): string {
  if (!url) return "";
  const { hostname } = new URL(url);
  if (hostname.includes("xn--") || isSharedHost(hostname)) return "";

  const name = (ownLabels(siteHost(url)).at(-1) ?? "")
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
