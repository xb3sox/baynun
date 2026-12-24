import * as z from "zod";

export const checkoutSchema = z.object({
  variant: z.object({
    id: z.string(),
  }),
  referenceId: z.string(),
  /**
   * The total the customer was shown, in minor units. It never sets the
   * price: the provider refuses the checkout when it would charge another.
   * The API refuses a plan checkout without it; a top-up pack sends none.
   */
  shownTotal: z.number().int().nonnegative().optional(),
  discount: z
    .object({
      code: z.string(),
    })
    .optional(),
  redirect: z.object({
    success: z.url(),
    cancel: z.url(),
  }),
});

export type CheckoutPayload = z.infer<typeof checkoutSchema>;
