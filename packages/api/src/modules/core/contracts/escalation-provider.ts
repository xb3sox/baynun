import * as z from "zod";

import { workspaceIdSchema } from "./errors";

export const escalationCustomerSchema = z.object({
  visitorId: z.string().min(1),
  email: z.string().email().optional(),
  name: z.string().optional(),
});

export const escalationAttachmentSchema = z.object({
  filename: z.string().min(1),
  mimeType: z.string().min(1),
  sizeBytes: z.number().int().positive(),
  downloadUrl: z.string().url().optional(),
  buffer: z.instanceof(Buffer).optional(),
});

export const escalationHandoffInputSchema = z.object({
  workspaceId: workspaceIdSchema,
  conversationId: z.string().min(1),
  customer: escalationCustomerSchema,
  recentMessages: z.array(
    z.object({
      role: z.string().min(1),
      content: z.string(),
      timestamp: z.date(),
    }),
  ),
  attachments: z.array(escalationAttachmentSchema).max(20).optional(),
  reason: z.enum(["user_request", "frustration_detected", "unsupported_query"]),
});

export const escalationHandoffOutputSchema = z.object({
  externalConversationId: z.string().min(1),
  inboxId: z.string().min(1),
  status: z.enum(["assigned", "queued"]),
  onlineAgents: z.number().int().nonnegative().optional(),
  available: z.boolean().optional(),
});

export const escalationAvailabilitySchema = z.object({
  available: z.boolean(),
  onlineAgents: z.number().int().nonnegative(),
});

export type EscalationAttachment = z.infer<typeof escalationAttachmentSchema>;
export type EscalationCustomer = z.infer<typeof escalationCustomerSchema>;
export type EscalationHandoffInput = z.infer<
  typeof escalationHandoffInputSchema
>;
export type EscalationHandoffOutput = z.infer<
  typeof escalationHandoffOutputSchema
>;
export type EscalationAvailability = z.infer<
  typeof escalationAvailabilitySchema
>;

export interface IEscalationProvider {
  /**
   * `builtin`: staff answer inside this app (conversation goes to `waiting`).
   * Omitted / `external`: an external inbox (Chatwoot) owns the handoff.
   * `helpdesk`: a workspace helpdesk (Zendesk, HubSpot, Freshdesk) owns it as
   * a ticket; the provider records its own ticket mapping.
   */
  readonly kind?: "builtin" | "external" | "helpdesk";
  checkAvailability(workspaceId: string): Promise<EscalationAvailability>;
  createHandoff(
    input: EscalationHandoffInput,
  ): Promise<EscalationHandoffOutput>;
  sendMessage(
    workspaceId: string,
    externalConversationId: string,
    message: string,
    attachments?: EscalationAttachment[],
  ): Promise<void>;
  verifyWebhookSignature(
    signature: string,
    payload: string,
    timestampHeader?: string,
  ): boolean;
}
