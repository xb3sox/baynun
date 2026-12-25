import { BillingProvider, NO_FOUNDING, PORTAL_RETENTION } from "../types";
import { checkout, getBillingPortal } from "./checkout";
import { updateSubscription } from "./subscription";
import { getUsage, recordUsage } from "./usage";
import { webhookHandler } from "./webhook";

import type { BillingProviderStrategy } from "../types";

export const strategy = {
  webhookHandler,
  checkout,
  getBillingPortal,
  updateSubscription,
  recordUsage,
  getUsage,
  ...PORTAL_RETENTION,
  ...NO_FOUNDING,
  // Cancel (and pause, where offered) finish in the provider's portal.
  cancelSubscription: ({ redirectUrl, referenceId, user }) =>
    getBillingPortal({ redirectUrl, referenceId, user }),
  provider: BillingProvider.POLAR,
} satisfies BillingProviderStrategy;
