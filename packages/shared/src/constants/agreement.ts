export interface Agreement {
  /** Changing it asks every workspace owner again. */
  readonly version: string;
  /** Its page: `/legal/<slug>`, published in Arabic and English. */
  readonly slug: string;
}

/**
 * The agreement a person accepts before their first workspace (#1031). The
 * version is the date on its page: a new text gets a new date in both. `null`
 * turns it off: nothing is asked or refused.
 */
export const CURRENT_AGREEMENT: Agreement | null = {
  version: "2026-12-29",
  slug: "beta-agreement",
};
