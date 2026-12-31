/**
 * Pre-chat form (issue #56): per-agent, off by default. The visitor gives
 * only the fields the owner enabled, sent with the first message of a new
 * conversation; they land on the conversation's contact (name, email) and
 * lead (name, phone, email), the records the inbox and leads list show.
 */
import * as z from "zod";

import { and, eq } from "@workspace/db";
import { conversation } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";
import { checkVisitorDetails } from "@workspace/shared/visitor-details";

import { upsertConversationLead } from "../leads/service";
import { lockChatAfterContact } from "../privacy/contact-links";

import type { AgentPreChatForm, PreChatFieldKey } from "@workspace/db/schema";

export const PRE_CHAT_FIELDS = ["name", "email", "phone"] as const;

const fieldSettingSchema = z.object({
  enabled: z.boolean(),
  required: z.boolean(),
});

/** The owner's setting, as the agent PATCH accepts it. */
export const agentPreChatFormSchema = z.object({
  enabled: z.boolean(),
  fields: z.object({
    name: fieldSettingSchema,
    email: fieldSettingSchema,
    phone: fieldSettingSchema,
  }),
});

/** What the visitor sends with the first message; validated against the setting. */
export const preChatSubmissionSchema = z
  .object({
    name: z.string().max(200).optional(),
    email: z.string().max(320).optional(),
    phone: z.string().max(40).optional(),
  })
  .optional();

export type PreChatSubmission = z.infer<typeof preChatSubmissionSchema>;

export interface PublicPreChatForm {
  fields: { key: PreChatFieldKey; required: boolean }[];
}

/** The enabled fields, in display order; null when the form is off. */
export function publicPreChatForm(
  setting: AgentPreChatForm | null | undefined,
): PublicPreChatForm | null {
  if (!setting?.enabled) return null;
  const fields = PRE_CHAT_FIELDS.filter(
    (key) => setting.fields[key]?.enabled,
  ).map((key) => ({ key, required: setting.fields[key].required }));
  return fields.length > 0 ? { fields } : null;
}

export interface PreChatDetails {
  name?: string;
  email?: string;
  phone?: string;
}

export type PreChatFieldError = "required" | "invalid";

export interface PreChatCheck {
  /** The owner's form as it is now (null when off). */
  form: PublicPreChatForm | null;
  /** What may be stored: enabled fields only, normalised. */
  details: PreChatDetails | null;
  /** Per-field problems against the current form. */
  errors: Partial<Record<PreChatFieldKey, PreChatFieldError>>;
}

/**
 * Checks the visitor's answers against the owner's CURRENT form. Answers
 * for fields that are not enabled are dropped (never stored); a required
 * field must be present; email and phone must be valid.
 */
export function checkPreChatSubmission(
  setting: AgentPreChatForm | null | undefined,
  submission: PreChatSubmission,
): PreChatCheck {
  const form = publicPreChatForm(setting);
  const { details, errors } = checkVisitorDetails(
    form?.fields ?? [],
    submission,
  );
  const hasDetails = Boolean(details.name || details.email || details.phone);
  return { form, details: hasDetails ? details : null, errors };
}

/**
 * Stores the details on the conversation's contact and lead. Runs after the
 * turn created the conversation; a failure is logged, never thrown, so the
 * visitor's reply still streams. True once the conversation has its lead
 * (stored now, or already there): clients resend their answers until then,
 * so a failed save is retried on the next turn (`onlyIfNoLead`: a
 * conversation that already has its lead is left alone).
 */
export async function savePreChatDetails(input: {
  workspaceId: string;
  agentId: string;
  conversationId: string;
  details: PreChatDetails;
  onlyIfNoLead?: boolean;
}): Promise<boolean> {
  try {
    return await db.transaction(async (tx) => {
      if (!(await lockChatAfterContact(tx, input))) return false;
      const [conv] = await tx
        .select({
          visitorId: conversation.visitorId,
          channel: conversation.channel,
          leadCaptured: conversation.leadCaptured,
        })
        .from(conversation)
        .where(
          and(
            eq(conversation.id, input.conversationId),
            eq(conversation.workspaceId, input.workspaceId),
            eq(conversation.agentId, input.agentId),
          ),
        )
        .limit(1);
      if (!conv) return false;
      if (input.onlyIfNoLead && conv.leadCaptured) return true;
      await upsertConversationLead(tx, {
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        conversationId: input.conversationId,
        visitorId: conv.visitorId,
        channel: conv.channel,
        lead: input.details,
        capture: { by: "pre_chat" },
      });
      return true;
    });
  } catch (error) {
    logger.warn({ error }, "Pre-chat details could not be stored");
    return false;
  }
}
