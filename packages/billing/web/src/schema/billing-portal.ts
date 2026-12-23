import * as z from "zod";

export const getBillingPortalSchema = z.object({
  redirectUrl: z.url(),
  referenceId: z.string(),
  /** Stripe: open the cancel page of this subscription (our row's id). */
  cancelSubscriptionId: z.string().optional(),
});

export type GetBillingPortalPayload = z.infer<typeof getBillingPortalSchema>;
