import type { BillingProvider } from "./types";

export type { BillingProvider };

/**
 * Providers the production configuration guard checks the keys of. Add a
 * branch there before selecting another provider.
 */
export type SelectableBillingProvider = Extract<
  BillingProvider,
  "moyasar" | "stripe"
>;

/**
 * The billing provider this build uses: the one `providers/index.ts` and
 * `providers/env.ts` re-export (both assert they agree with it at compile
 * time). It has no runtime imports and reads no env, so the production
 * configuration guard and the worker can import it safely.
 *
 * To switch providers, change this value and point those two files at the
 * same provider folder.
 */
export const SELECTED_BILLING_PROVIDER =
  "stripe" satisfies SelectableBillingProvider;

export interface BillingCapabilities {
  /**
   * ZATCA tax invoices and credit notes: issued from the provider's confirmed
   * payments, which only Moyasar emits. Stripe (#839) sends its own invoices
   * and receipts.
   */
  readonly taxInvoices: boolean;
  /**
   * Top-up packs (#412): credits are granted from a confirmed payment event,
   * which only Moyasar emits, so another provider must not sell them.
   */
  readonly topUps: boolean;
}

export const BILLING_CAPABILITIES = {
  moyasar: { taxInvoices: true, topUps: true },
  stripe: { taxInvoices: false, topUps: false },
} as const satisfies Record<SelectableBillingProvider, BillingCapabilities>;

/** What the selected provider supports (import-pure, like the id). */
export const SELECTED_BILLING_CAPABILITIES: BillingCapabilities =
  BILLING_CAPABILITIES[SELECTED_BILLING_PROVIDER];
