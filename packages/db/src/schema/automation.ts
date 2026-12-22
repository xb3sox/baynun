import { relations, sql } from "drizzle-orm";
import {
  bigint,
  boolean,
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

import { createInsertSchema, createSelectSchema } from "../lib/zod";
import { organization, user } from "./auth";
import {
  conversation,
  conversationChannelEnum,
  conversationPriorityEnum,
  message,
} from "./conversations";

import type * as z from "zod";

/**
 * Inbox automation (issue #479): rules (event + conditions + actions) that
 * the worker runs, and macros (saved action sequences) staff run by hand.
 *
 * Events are captured by Postgres triggers (migration `inbox_automation`) on
 * `conversation`, `message` (visitor messages) and `conversation_label`, so
 * every channel and code path feeds the same queue. A trigger writes an
 * `automation_event` only while the workspace has an enabled rule for that
 * event. The worker sets `baynun.automation_chain` (the rules whose actions
 * are running) and `baynun.automation_root` (the change that started them)
 * before a rule's actions, and the trigger copies them into `rule_chain` and
 * `root_event_id`: a rule runs at most once per original change, so neither
 * its own changes nor other rules' changes run it again.
 */

export const automationEventTypeEnum = pgEnum("automation_event_type", [
  "conversation_created",
  "message_received",
  "conversation_updated",
]);

/** A finished event is deleted; its rule runs stay in `automation_rule_run`. */
export const automationEventStatusEnum = pgEnum("automation_event_status", [
  "pending",
  "processing",
  "failed",
]);

/** succeeded: every action applied (or already held); partial: some skipped. */
export const automationRunStatusEnum = pgEnum("automation_run_status", [
  "succeeded",
  "partial",
  "failed",
]);

type Channel = (typeof conversationChannelEnum.enumValues)[number];
type Priority = (typeof conversationPriorityEnum.enumValues)[number];

/** All of a rule's conditions must hold (AND). */
export type AutomationCondition =
  | { type: "channel"; channels: Channel[] }
  | { type: "label"; labelIds: string[] }
  | { type: "priority"; priorities: Priority[] }
  | { type: "text_contains"; values: string[] }
  | { type: "business_hours"; within: boolean };

export type AutomationAction =
  | { type: "assign_team"; teamId: string }
  | { type: "assign_user"; userId: string }
  | { type: "add_label"; labelId: string }
  | { type: "set_priority"; priority: Priority }
  | { type: "send_canned_reply"; cannedResponseId: string }
  | { type: "resolve" }
  | { type: "handoff" };

/** What one action did: no message text or personal data, only codes. */
export interface AutomationActionResult {
  type: AutomationAction["type"];
  outcome: "applied" | "unchanged" | "skipped" | "failed";
  /** Why it was skipped or failed (an API error code). */
  code?: string;
}

export const automationRule = pgTable(
  "automation_rule",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text().notNull(),
    event: automationEventTypeEnum().notNull(),
    conditions: jsonb()
      .$type<AutomationCondition[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    actions: jsonb().$type<AutomationAction[]>().notNull(),
    enabled: boolean().notNull().default(true),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("automation_rule_workspace_name_idx").on(t.workspaceId, t.name),
    // The triggers' "any enabled rule for this event?" check.
    index("automation_rule_workspace_event_idx")
      .on(t.workspaceId, t.event)
      .where(sql`${t.enabled}`),
    // Target of automation_rule_run's tenant-qualified FK.
    unique("automation_rule_id_workspace_unique").on(t.id, t.workspaceId),
  ],
);

export const automationEvent = pgTable(
  "automation_event",
  {
    // Database default: the triggers insert these rows.
    id: text()
      .primaryKey()
      .default(sql`gen_random_uuid()::text`),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    conversationId: text().notNull(),
    // The visitor message of a `message_received` event.
    messageId: text().references(() => message.id, { onDelete: "cascade" }),
    event: automationEventTypeEnum().notNull(),
    // Rules whose actions caused this event (loop guard).
    ruleChain: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    // The staff, visitor or system change whose rules caused this event
    // (null: this event is that change). Not a foreign key: finished events
    // are deleted.
    rootEventId: text(),
    // The writing transaction: one conversation event per transaction (a
    // macro or a takeover changing several fields runs the rules once).
    txId: bigint({ mode: "number" })
      .notNull()
      .default(sql`txid_current()`),
    status: automationEventStatusEnum().notNull().default("pending"),
    attempts: integer().notNull().default(0),
    // When it may be claimed: now, the lease end while processing, or the
    // retry backoff after a failed pass (database clock).
    nextAttemptAt: timestamp().notNull().defaultNow(),
    lastError: text(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "automation_event_conversation_workspace_fk",
      columns: [t.conversationId, t.workspaceId],
      foreignColumns: [conversation.id, conversation.workspaceId],
    }).onDelete("cascade"),
    index("automation_event_due_idx")
      .on(t.nextAttemptAt)
      .where(sql`${t.status} in ('pending', 'processing')`),
    index("automation_event_workspace_idx").on(t.workspaceId),
    index("automation_event_conversation_idx").on(t.conversationId),
    index("automation_event_message_idx").on(t.messageId),
    uniqueIndex("automation_event_coalesce_idx")
      .on(t.conversationId, t.txId, t.ruleChain)
      .where(sql`${t.messageId} is null`),
  ],
);

/**
 * One rule run on one event. Unique per rule and root change: a retried
 * event, or an event other rules' actions caused, never runs a rule again.
 */
export const automationRuleRun = pgTable(
  "automation_rule_run",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    ruleId: text().notNull(),
    eventId: text().notNull(),
    // The event's root change (the event itself when it has none).
    rootEventId: text().notNull(),
    conversationId: text().notNull(),
    event: automationEventTypeEnum().notNull(),
    status: automationRunStatusEnum().notNull(),
    results: jsonb().$type<AutomationActionResult[]>().notNull(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "automation_rule_run_rule_workspace_fk",
      columns: [t.ruleId, t.workspaceId],
      foreignColumns: [automationRule.id, automationRule.workspaceId],
    }).onDelete("cascade"),
    foreignKey({
      name: "automation_rule_run_conversation_workspace_fk",
      columns: [t.conversationId, t.workspaceId],
      foreignColumns: [conversation.id, conversation.workspaceId],
    }).onDelete("cascade"),
    uniqueIndex("automation_rule_run_rule_root_idx").on(
      t.ruleId,
      t.rootEventId,
    ),
    index("automation_rule_run_rule_created_idx").on(t.ruleId, t.createdAt),
    index("automation_rule_run_workspace_idx").on(t.workspaceId),
    // Run-log retention (the worker prunes old runs).
    index("automation_rule_run_created_idx").on(t.createdAt),
    index("automation_rule_run_conversation_idx").on(t.conversationId),
  ],
);

/** A saved action sequence staff run on a conversation in one click. */
export const inboxMacro = pgTable(
  "inbox_macro",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text().notNull(),
    actions: jsonb().$type<AutomationAction[]>().notNull(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("inbox_macro_workspace_name_idx").on(t.workspaceId, t.name),
  ],
);

export const automationRuleRelations = relations(
  automationRule,
  ({ one, many }) => ({
    workspace: one(organization, {
      fields: [automationRule.workspaceId],
      references: [organization.id],
    }),
    runs: many(automationRuleRun),
  }),
);

export const automationRuleRunRelations = relations(
  automationRuleRun,
  ({ one }) => ({
    rule: one(automationRule, {
      fields: [automationRuleRun.ruleId],
      references: [automationRule.id],
    }),
  }),
);

export const inboxMacroRelations = relations(inboxMacro, ({ one }) => ({
  workspace: one(organization, {
    fields: [inboxMacro.workspaceId],
    references: [organization.id],
  }),
}));

export const insertAutomationRuleSchema = createInsertSchema(automationRule);
export const selectAutomationRuleSchema = createSelectSchema(automationRule);
export const selectAutomationEventSchema = createSelectSchema(automationEvent);
export const selectAutomationRuleRunSchema =
  createSelectSchema(automationRuleRun);
export const insertInboxMacroSchema = createInsertSchema(inboxMacro);
export const selectInboxMacroSchema = createSelectSchema(inboxMacro);

export type SelectAutomationRule = z.infer<typeof selectAutomationRuleSchema>;
export type SelectAutomationEvent = z.infer<typeof selectAutomationEventSchema>;
export type SelectAutomationRuleRun = z.infer<
  typeof selectAutomationRuleRunSchema
>;
export type SelectInboxMacro = z.infer<typeof selectInboxMacroSchema>;
