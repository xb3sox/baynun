import { z } from "zod";

export * from "./billing-portal";
export * from "./cancel";
export * from "./checkout";
export * from "./usage";

export const getSummarySchema = z.object({
  // An empty id must not reach the handlers as a scope (#413 review).
  referenceId: z.string().min(1).optional(),
});

export type GetSummaryPayload = z.infer<typeof getSummarySchema>;
