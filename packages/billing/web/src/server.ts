import { strategy } from "./providers";

export type {
  BillingPaymentEvent,
  BillingTx,
  BillingUser,
} from "./providers/types";

export const {
  webhookHandler,
  checkout,
  getBillingPortal,
  provider,
  updateSubscription,
  recordUsage,
  getUsage,
  retention,
  cancelSubscription,
  canChangeRenewal,
  checkCancelable,
} = strategy;
