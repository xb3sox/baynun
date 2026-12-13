/**
 * Contact filters (issue #480): one shape for an ad-hoc list filter and a
 * saved segment, turned into SQL that is always scoped to one workspace.
 * Label and channel conditions look through the contact's conversations.
 */
import * as z from "zod";

import { and, eq, inArray, not, or, sql } from "@workspace/db";
import {
  contact,
  conversation,
  conversationChannelEnum,
  conversationLabel,
  whatsappOptOut,
} from "@workspace/db/schema";

import { likePattern } from "../leads/service";
import { FIELD_KEY, MAX_FIELD_VALUE_CHARS } from "./fields";

import type { SQL } from "@workspace/db";
import type { ContactSegmentFilter } from "@workspace/db/schema";

export const contactFilterSchema = z
  .object({
    q: z.string().trim().min(1).max(120).optional(),
    channel: z.enum(conversationChannelEnum.enumValues).optional(),
    labelIds: z.array(z.string().trim().min(1).max(128)).max(20).optional(),
    fields: z
      .array(
        z
          .object({
            key: z.string().regex(FIELD_KEY),
            op: z.enum(["eq", "contains", "set", "unset"]),
            value: z
              .string()
              .trim()
              .min(1)
              .max(MAX_FIELD_VALUE_CHARS)
              .optional(),
          })
          .refine(
            (c) =>
              (c.op === "eq" || c.op === "contains") ===
              (c.value !== undefined),
            {
              message: "eq and contains need a value; set and unset take none",
            },
          ),
      )
      .max(10)
      .optional(),
    whatsappOptedOut: z.boolean().optional(),
  })
  .strict() satisfies z.ZodType<ContactSegmentFilter>;

export type ContactFilter = z.infer<typeof contactFilterSchema>;

/** A `filter` query parameter: JSON text of the schema above. */
export const contactFilterParam = z
  .string()
  .max(4000)
  .transform((raw, ctx) => {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed;
    } catch {
      ctx.addIssue({ code: "custom", message: "filter must be JSON" });
      return z.NEVER;
    }
  })
  .pipe(contactFilterSchema);

function builtInColumn(key: string) {
  if (key === "name") return contact.name;
  if (key === "email") return contact.email;
  if (key === "phone") return contact.phone;
  return null;
}

function fieldCondition(
  condition: NonNullable<ContactFilter["fields"]>[number],
): SQL | undefined {
  const column = builtInColumn(condition.key);
  const value = condition.value ?? "";
  if (column) {
    switch (condition.op) {
      case "eq":
        return sql`lower(${column}) = lower(${value})`;
      case "contains":
        return sql`${column} ilike ${likePattern(value)}`;
      case "set":
        return sql`${column} is not null`;
      case "unset":
        return sql`${column} is null`;
    }
  }
  const text = sql`(${contact.customFields} ->> ${condition.key})`;
  switch (condition.op) {
    case "eq":
      return sql`${text} = ${value}`;
    case "contains":
      return sql`${text} ilike ${likePattern(value)}`;
    case "set":
      return sql`coalesce(${text}, '') <> ''`;
    case "unset":
      return sql`coalesce(${text}, '') = ''`;
  }
}

/** Every condition of `filter`, ANDed, for contacts of `workspaceId`. */
export function contactFilterSql(
  workspaceId: string,
  filter: ContactFilter,
): SQL | undefined {
  const conditions: Array<SQL | undefined> = [];
  if (filter.q) {
    const pattern = likePattern(filter.q);
    conditions.push(
      or(
        sql`${contact.name} ilike ${pattern}`,
        sql`${contact.email} ilike ${pattern}`,
        sql`${contact.phone} ilike ${pattern}`,
      ),
    );
  }
  if (filter.channel) {
    conditions.push(
      or(
        eq(contact.channel, filter.channel),
        sql`exists (select 1 from ${conversation} where ${and(
          eq(conversation.contactId, contact.id),
          eq(conversation.workspaceId, workspaceId),
          eq(conversation.channel, filter.channel),
        )})`,
      ),
    );
  }
  if (filter.labelIds && filter.labelIds.length > 0) {
    conditions.push(
      sql`exists (select 1 from ${conversationLabel} inner join ${conversation} on ${and(
        eq(conversation.id, conversationLabel.conversationId),
        eq(conversation.workspaceId, workspaceId),
      )} where ${and(
        eq(conversation.contactId, contact.id),
        eq(conversationLabel.workspaceId, workspaceId),
        inArray(conversationLabel.labelId, filter.labelIds),
      )})`,
    );
  }
  for (const condition of filter.fields ?? []) {
    conditions.push(fieldCondition(condition));
  }
  if (filter.whatsappOptedOut !== undefined) {
    const optedOut = sql`exists (select 1 from ${whatsappOptOut} where ${and(
      eq(whatsappOptOut.contactId, contact.id),
      eq(whatsappOptOut.workspaceId, workspaceId),
      eq(whatsappOptOut.optedOut, true),
    )})`;
    conditions.push(filter.whatsappOptedOut ? optedOut : not(optedOut));
  }
  return and(...conditions);
}
