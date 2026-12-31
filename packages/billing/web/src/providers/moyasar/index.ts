import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { BillingProvider } from "../types";
import {
  canChangeRenewal,
  cancelSubscription,
  checkCancelable,
} from "./cancel";
import { checkout, getBillingPortal } from "./checkout";
import { closeFoundingCheckouts, quotePlans } from "./founding-checkouts";
import { webhookHandler } from "./webhook";

import type { BillingProviderStrategy } from "../types";

export { addInterval } from "./payment";
export {
  isFoundingPeriod,
  planOfVariant,
  FOUNDING_END_MARGIN_MS,
  RESERVATION_TTL_MS,
} from "./founding";
export {
  classifyPayment,
  ledgerEventsFor,
  otherPaymentReason,
  transition,
} from "./lifecycle";
export { reconcileMoyasarPayments, RECONCILE_DEFAULTS } from "./reconcile";
export type { ReconcileOptions, ReconcileResult } from "./reconcile";
export { renewMoyasarSubscriptions, RENEWAL_DEFAULTS } from "./renewal";
export {
  isBillingSandbox,
  SANDBOX_INVOICE_PATH,
  SANDBOX_OUTCOMES,
} from "./sandbox";
export type { SandboxOutcome } from "./sandbox";
export { getSandboxInvoice, paySandboxInvoice } from "./sandbox-pay";
export type { SandboxInvoiceView } from "./sandbox-pay";
export type {
  DunningStage,
  RenewalDowngradeNotice,
  RenewalDunningNotice,
  RenewalNotice,
  RenewalOptions,
  RenewalPriceChange,
  RenewalResult,
} from "./renewal";

// Typed by the shared contract so callers type-check whichever provider is
// selected (a bare `() => ...` stub would narrow the parameters away).
// Only flat variants are sold through Moyasar, so there are no seats to sync.
const updateSubscription: BillingProviderStrategy["updateSubscription"] = () =>
  Promise.resolve();
// Moyasar has no metered billing.
const recordUsage: BillingProviderStrategy["recordUsage"] = () =>
  Promise.resolve({ recorded: false });
const getUsage: BillingProviderStrategy["getUsage"] = () =>
  Promise.reject(
    new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "billing:error.usageRetrieve",
    }),
  );

/**
 * Moyasar is a payment gateway, not a subscription system: checkout is one
 * hosted invoice per plan period, and the authenticated webhook (re-fetched
 * from Moyasar's API) is the only thing that activates a period.
 */
export const strategy = {
  webhookHandler,
  checkout,
  quotePlans,
  closeFoundingCheckouts,
  getBillingPortal,
  updateSubscription,
  recordUsage,
  getUsage,
  // No pause: a renewal is one invoice per period, and no pause logic exists.
  retention: { pause: false, downgrade: true },
  cancelSubscription,
  canChangeRenewal,
  checkCancelable,
  provider: BillingProvider.MOYASAR,
} satisfies BillingProviderStrategy;
