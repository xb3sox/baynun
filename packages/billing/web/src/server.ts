import { strategy } from "./providers";

export {
  fillSeatIdentity,
  foundingSeatStatus,
  grantSeat,
  withdrawSeat,
} from "./providers/moyasar/founding";
export type {
  FoundingReason,
  FoundingSeatStatus,
  GrantSeatResult,
} from "./providers/moyasar/founding";
export type {
  BillingPaymentEvent,
  BillingTx,
  BillingUser,
  PlanQuote,
  PlanQuotes,
} from "./providers/types";

export const {
  webhookHandler,
  checkout,
  quotePlans,
  closeFoundingCheckouts,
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
