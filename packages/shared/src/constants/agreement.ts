export interface Agreement {
  /** Changing it asks every workspace owner again. */
  readonly version: string;
  /** Its page: `/legal/<slug>`, published in Arabic and English. */
  readonly slug: string;
}

/**
 * The agreement a person accepts before their first workspace (#1031). `null`
 * until the owner approves the text (#118): nothing is asked or refused.
 */
export const CURRENT_AGREEMENT: Agreement | null = null;
