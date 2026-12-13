/**
 * Pure helpers for the Messenger and Instagram card (issue #107): no React,
 * no network.
 */

/** Query params the API's OAuth callback adds when it sends the owner back. */
export const META_OUTCOME_PARAMS = [
  "meta",
  "selection",
  "connected",
  "taken",
  "failed",
] as const;

/**
 * How the last Facebook sign-in went: `select` sends the admin to tick the
 * Pages to connect; the others end it.
 */
export type MetaSignInOutcome =
  | { status: "select"; selectionId: string }
  | { status: "none" | "failed" | "denied" };

const SELECTION_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** How the last Meta sign-in went, from the URL; null when there was none. */
export function metaSignInOutcomeOf(
  params: Pick<URLSearchParams, "get">,
): MetaSignInOutcome | null {
  const status = params.get("meta");
  if (status === "select") {
    const selectionId = params.get("selection");
    return selectionId && SELECTION_ID.test(selectionId)
      ? { status, selectionId }
      : null;
  }
  if (status === "none" || status === "failed" || status === "denied") {
    return { status };
  }
  return null;
}

/** The same query without the OAuth outcome, once it has been shown. */
export function withoutMetaOutcome(query: string): string {
  const next = new URLSearchParams(query);
  for (const name of META_OUTCOME_PARAMS) next.delete(name);
  return next.toString();
}

/**
 * Pages ticked when the selection opens: the ones connected to this
 * workspace. A Page disconnected here stays unticked.
 */
export function initiallyTicked(
  pages: readonly { pageId: string; connected: boolean }[],
): string[] {
  return pages.filter((page) => page.connected).map((page) => page.pageId);
}

/** Meta refused the Page's access: an admin has to sign in again. */
export function needsReconnect(page: {
  status: string;
  disabledReason: string | null;
}): boolean {
  return page.status === "disabled" && page.disabledReason === "token_revoked";
}

/** Public profile links of a connected Page; none for a test Page. */
export function metaPageLinks(page: {
  pageId: string;
  instagramUsername: string | null;
  sandbox: boolean;
}): { facebook: string | null; instagram: string | null } {
  if (page.sandbox) return { facebook: null, instagram: null };
  return {
    facebook: `https://www.facebook.com/${encodeURIComponent(page.pageId)}`,
    instagram: page.instagramUsername
      ? `https://www.instagram.com/${encodeURIComponent(page.instagramUsername)}/`
      : null,
  };
}
