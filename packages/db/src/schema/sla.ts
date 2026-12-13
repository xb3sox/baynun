import { relations, sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { generateId } from "@workspace/shared/utils";

import {
  createInsertSchema,
  createSelectSchema,
  createUpdateSchema,
} from "../lib/zod";
import { organization } from "./auth";
import { conversation } from "./conversations";

import type * as z from "zod";

/**
 * Inbox SLAs (issue #521). A policy sets response and resolution targets
 * (in business minutes) and the rules (priority, channel, labels) that pick
 * it. Each stay of a conversation in the human queue that a policy matches
 * is one cycle (`conversation_sla`), with the policy's targets copied in, so
 * editing a policy never rewrites a running clock or a past report. The
 * cycle's outcomes and alerts are `sla_event` rows: one per target instance
 * and kind, so a repeated sweep can never alert or count twice.
 */

export const slaTargetEnum = pgEnum("sla_target", [
  "first_response",
  "next_response",
  "resolution",
]);

export const slaEventKindEnum = pgEnum("sla_event_kind", [
  "near_breach",
  "breached",
  "met",
]);

type ConversationRow = typeof conversation.$inferSelect;

export const slaPolicy = pgTable(
  "sla_policy",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text().notNull(),
    enabled: boolean().notNull().default(true),
    // Targets in business minutes; null: not tracked. At least one is set.
    firstResponseMinutes: integer(),
    nextResponseMinutes: integer(),
    resolutionMinutes: integer(),
    // Count only the agent's business hours (else around the clock).
    businessHoursOnly: boolean().notNull().default(true),
    // Rules: every non-empty list must match (any label of the list).
    priorities: jsonb()
      .$type<ConversationRow["priority"][]>()
      .notNull()
      .default([]),
    channels: jsonb()
      .$type<NonNullable<ConversationRow["channel"]>[]>()
      .notNull()
      .default([]),
    labelIds: jsonb().$type<string[]>().notNull().default([]),
    // First match wins, lowest position first.
    position: integer().notNull().default(0),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("sla_policy_workspace_name_idx").on(t.workspaceId, t.name),
    index("sla_policy_workspace_position_idx").on(t.workspaceId, t.position),
    check(
      "sla_policy_has_target_check",
      sql`coalesce(${t.firstResponseMinutes}, ${t.nextResponseMinutes}, ${t.resolutionMinutes}) is not null`,
    ),
  ],
);

/** One SLA cycle: a stay in the human queue under one policy. */
export const conversationSla = pgTable(
  "conversation_sla",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    conversationId: text().notNull(),
    // The policy that matched; kept as a name and targets if it is deleted.
    policyId: text().references(() => slaPolicy.id, { onDelete: "set null" }),
    policyName: text().notNull(),
    firstResponseMinutes: integer(),
    nextResponseMinutes: integer(),
    resolutionMinutes: integer(),
    businessHoursOnly: boolean().notNull(),
    startedAt: timestamp().notNull(),
    // A policy that matched only after staff replied in this queue stay: the
    // latest such reply. The cycle then has no first response to time.
    answeredAt: timestamp(),
    // Resolved or handed back to the AI.
    endedAt: timestamp(),
    // Last sweep pass over the cycle (alerts, outcomes).
    checkedAt: timestamp(),
    // Every outcome recorded after the end: the sweep is done with it.
    settledAt: timestamp(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "conversation_sla_conversation_workspace_fk",
      columns: [t.conversationId, t.workspaceId],
      foreignColumns: [conversation.id, conversation.workspaceId],
    }).onDelete("cascade"),
    // At most one running cycle per conversation.
    uniqueIndex("conversation_sla_open_idx")
      .on(t.conversationId)
      .where(sql`${t.endedAt} is null`),
    // The sweep: unsettled cycles, least recently checked first.
    index("conversation_sla_unsettled_idx")
      .on(t.checkedAt)
      .where(sql`${t.settledAt} is null`),
    index("conversation_sla_workspace_started_idx").on(
      t.workspaceId,
      t.startedAt,
    ),
    index("conversation_sla_conversation_idx").on(t.conversationId),
    index("conversation_sla_policy_idx").on(t.policyId),
    // Target of sla_event's tenant-qualified FK.
    unique("conversation_sla_id_workspace_unique").on(t.id, t.workspaceId),
  ],
);

/**
 * An alert or outcome of one target instance (a first response, one
 * next-response wait, or resolution), keyed by the instance's start.
 */
export const slaEvent = pgTable(
  "sla_event",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    conversationSlaId: text().notNull(),
    target: slaTargetEnum().notNull(),
    kind: slaEventKindEnum().notNull(),
    targetStartedAt: timestamp().notNull(),
    dueAt: timestamp(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "sla_event_cycle_workspace_fk",
      columns: [t.conversationSlaId, t.workspaceId],
      foreignColumns: [conversationSla.id, conversationSla.workspaceId],
    }).onDelete("cascade"),
    uniqueIndex("sla_event_instance_kind_idx").on(
      t.conversationSlaId,
      t.target,
      t.targetStartedAt,
      t.kind,
    ),
    // Reports: met / missed in a period.
    index("sla_event_workspace_kind_created_idx").on(
      t.workspaceId,
      t.kind,
      t.createdAt,
    ),
  ],
);

export const slaPolicyRelations = relations(slaPolicy, ({ one, many }) => ({
  workspace: one(organization, {
    fields: [slaPolicy.workspaceId],
    references: [organization.id],
  }),
  cycles: many(conversationSla),
}));

export const conversationSlaRelations = relations(
  conversationSla,
  ({ one, many }) => ({
    conversation: one(conversation, {
      fields: [conversationSla.conversationId],
      references: [conversation.id],
    }),
    policy: one(slaPolicy, {
      fields: [conversationSla.policyId],
      references: [slaPolicy.id],
    }),
    events: many(slaEvent),
  }),
);

export const slaEventRelations = relations(slaEvent, ({ one }) => ({
  cycle: one(conversationSla, {
    fields: [slaEvent.conversationSlaId],
    references: [conversationSla.id],
  }),
}));

export const insertSlaPolicySchema = createInsertSchema(slaPolicy);
export const selectSlaPolicySchema = createSelectSchema(slaPolicy);
export const updateSlaPolicySchema = createUpdateSchema(slaPolicy);

export const selectConversationSlaSchema = createSelectSchema(conversationSla);
export const selectSlaEventSchema = createSelectSchema(slaEvent);

export type SelectSlaPolicy = z.infer<typeof selectSlaPolicySchema>;
export type SelectConversationSla = z.infer<typeof selectConversationSlaSchema>;
export type SelectSlaEvent = z.infer<typeof selectSlaEventSchema>;
