/**
 * Worker entry for Moyasar payment reconciliation (issue #141). Import it
 * only when Moyasar is the selected billing provider and its keys are set:
 * the Moyasar env preset validates its keys on import.
 *
 * It runs the same settlement code as the webhook (`processPayment`) with the
 * same transactional callback (audit + tax invoice), so a missed `payment_paid` activates the
 * plan exactly once and a dashboard refund missed by the webhook still ends
 * the period.
 *
 * Each pass first issues renewal invoices for periods about to end and
 * moves lapsed ones to `past_due` (issue #69); a year's renewal is issued
 * 7 days ahead and its payer emailed (issue #590); unpaid 7 days after the end
 * they are downgraded to Free, with dunning emails on days 0, 3 and 6
 * (issue #670) and one at the downgrade (issue #378). A renewal failure is
 * logged and never blocks reconciliation.
 */
import {
  reconcileMoyasarPayments,
  renewMoyasarSubscriptions,
} from "@workspace/billing-web/moyasar";
import { logger } from "@workspace/shared/logger";

import { onPaymentEvent } from "./payment-events";
import { billingPageUrl, notifyPriceChange } from "./price-change";
import { notifyDowngrade, notifyDowngradeWarning } from "./renewal-downgrade";
import { notifyRenewalNotice } from "./renewal-notice";

import type {
  ReconcileOptions,
  ReconcileResult,
} from "@workspace/billing-web/moyasar";

export type BillingReconcileOptions = Omit<ReconcileOptions, "onPaymentEvent">;
export type { ReconcileResult };

/** Where a paid (or abandoned) renewal invoice sends the payer back. */
const renewalReturnUrl = async (referenceId: string) => {
  const url = await billingPageUrl(referenceId);
  if (!url) throw new Error("URL is not set");
  return url;
};

const runRenewals = async (referenceIds?: string[], now?: () => Date) => {
  // The public app URL; required in production by the startup guard.
  if (!process.env.URL?.trim()) {
    logger.warn("[moyasar] URL is not set; renewal invoices are not issued");
    return;
  }
  try {
    await renewMoyasarSubscriptions({
      // The workspace's billing page, where the renewal link is shown.
      returnUrl: renewalReturnUrl,
      onPriceChange: (notice) => notifyPriceChange(notice),
      onRenewalNotice: (notice) => notifyRenewalNotice(notice),
      onDowngradeWarning: (notice) => notifyDowngradeWarning(notice),
      onDowngrade: (notice) => notifyDowngrade(notice),
      referenceIds,
      now,
    });
  } catch (error) {
    logger.error(`[moyasar] renewal pass failed: ${String(error)}`);
  }
};

export const runBillingReconciliation = async (
  options: BillingReconcileOptions = {},
): Promise<ReconcileResult> => {
  await runRenewals(options.referenceIds, options.now);
  return reconcileMoyasarPayments({ ...options, onPaymentEvent });
};
