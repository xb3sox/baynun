import { Flag, isFlagEnabled } from "@workspace/flags";

/**
 * Whether the competitor pages (`/compare/*`, `/alternatives/*`) and posts
 * that name a competitor are public. Off until the owner and counsel approve
 * naming competitors (#124): while off, they return 404 and stay out of the
 * sitemap. Turn on with `NEXT_PUBLIC_FLAG_COMPETITOR_PAGES=true` (#849) only
 * once #124 is approved; see `docs/MARKETING_HONESTY.md`.
 */
export const isComparisonsPublished = (): boolean =>
  isFlagEnabled(Flag.COMPETITOR_PAGES);
