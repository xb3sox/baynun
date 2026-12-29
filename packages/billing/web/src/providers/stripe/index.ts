import { BillingProvider, PORTAL_RETENTION } from "../types";
import { checkout } from "./checkout";
import { getBillingPortal } from "./customer";
import { closeFoundingCheckouts, quotePlans } from "./founding-checkouts";
import { updateSubscription } from "./subscription";
import { getUsage, recordUsage } from "./usage";
import { webhookHandler } from "./webhook";

import type { BillingProviderStrategy } from "../types";

export const strategy = {
  webhookHandler,
  checkout,
  quotePlans,
  closeFoundingCheckouts,
  getBillingPortal,
  updateSubscription,
  recordUsage,
  getUsage,
  ...PORTAL_RETENTION,
  // Cancel (and pause, where offered) finish in the provider's portal.
  cancelSubscription: ({ redirectUrl, referenceId, user }) =>
    getBillingPortal({ redirectUrl, referenceId, user }),
  provider: BillingProvider.STRIPE,
} satisfies BillingProviderStrategy;
