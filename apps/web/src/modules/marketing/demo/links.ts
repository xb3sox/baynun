import { pathsConfig } from "~/config/paths";

/** The share link of a demo (issue #580), without the locale prefix. */
export const demoPath = (token: string) =>
  `${pathsConfig.marketing.demo.index}/${encodeURIComponent(token)}`;

/**
 * The sales claim link: its route swaps the key for the claim cookie and
 * redirects to the plain demo page (the share link only chats).
 */
export const demoClaimLinkPath = (token: string, key: string) =>
  `${demoPath(token)}/claim?${new URLSearchParams({ key })}`;

/** The httpOnly cookie that keeps the claim secret for the demo's creator. */
export const demoClaimCookie = (token: string) =>
  `demo_claim_${token.replace(/[^\w-]/g, "")}`;

/** The claim secret lives as long as the demo (14 days). */
export const CLAIM_COOKIE_MAX_AGE = 14 * 24 * 60 * 60;

/**
 * Signup for a claim: back to the demo page afterwards; the UTM labels
 * credit the demo in the signup source (#564). Never carries the claim key.
 */
export const demoClaimPath = (token: string) => {
  const query = new URLSearchParams({
    redirectTo: demoPath(token),
    utm_source: "demo",
    utm_campaign: "claim",
  });
  return `${pathsConfig.auth.register}?${query}`;
};
