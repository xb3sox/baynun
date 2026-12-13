import * as z from "zod";

import { CANCEL_DETAILS_MAX_LENGTH, CancelReason } from "@workspace/billing";

const reasons = Object.values(CancelReason) as [
  CancelReason,
  ...CancelReason[],
];

/** One period of the workspace (issue #585). */
export const getCancelOptionsSchema = z.object({
  referenceId: z.string().min(1),
  subscriptionId: z.string().min(1).max(64),
});

export type GetCancelOptionsPayload = z.infer<typeof getCancelOptionsSchema>;

/**
 * The exit survey (issue #585): exactly one reason; `other` needs its text,
 * any other reason drops it. `accept: "downgrade"` takes the price offer.
 */
export const cancelSubscriptionSchema = z
  .object({
    referenceId: z.string().min(1),
    subscriptionId: z.string().min(1).max(64),
    reason: z.enum(reasons),
    details: z
      .string()
      .trim()
      .max(CANCEL_DETAILS_MAX_LENGTH)
      .optional()
      .transform((value) => value || undefined),
    accept: z.enum(["downgrade"]).optional(),
    locale: z.string().min(2).max(10),
    redirectUrl: z.url(),
  })
  .refine((input) => input.reason !== CancelReason.OTHER || input.details, {
    message: "Tell us why",
    path: ["details"],
  })
  .transform((input) => ({
    ...input,
    details: input.reason === CancelReason.OTHER ? input.details : undefined,
  }));

export type CancelSubscriptionPayload = z.infer<
  typeof cancelSubscriptionSchema
>;
