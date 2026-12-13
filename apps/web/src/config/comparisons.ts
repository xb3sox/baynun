/**
 * Whether the competitor pages (`/compare/*`, `/alternatives/*`) are public.
 * Off until the owner and counsel approve naming competitors (#124): while
 * off, both routes return 404 and stay out of the sitemap. Turn it on only in
 * a PR that links the #124 approval.
 */
export const IS_COMPARISONS_PUBLISHED: boolean = false;
