import { connection } from "next/server";

import { isZapierEnabled } from "@workspace/api/zapier-flag";

/**
 * Help articles about a feature that ships dark: hidden (404, out of the
 * index and the sitemap) until its flag is on (issue #771).
 */
const FLAGGED_DOCS: ReadonlyMap<string, () => boolean> = new Map([
  ["connect-zapier", isZapierEnabled],
]);

/** Behind a flag: never prerendered, so the flag is read per request. */
export const isFlaggedDoc = (slug: string): boolean => FLAGGED_DOCS.has(slug);

/** Whether a published help article may be shown right now. */
export const isDocPublished = (slug: string): boolean =>
  FLAGGED_DOCS.get(slug)?.() ?? true;

/**
 * `isDocPublished` for a page render: a flagged article waits for the
 * request, so a build with the flag on cannot cache it for a runtime with
 * the flag off (or the other way round).
 */
export async function isDocPublishedAtRequest(slug: string): Promise<boolean> {
  if (isFlaggedDoc(slug)) await connection();
  return isDocPublished(slug);
}
