import { relations } from "drizzle-orm";
import {
  boolean,
  foreignKey,
  index,
  pgEnum,
  pgTable,
  primaryKey,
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
import { organization, user } from "./auth";
import { contact, conversation, message } from "./conversations";

import type * as z from "zod";

export const notificationTypeEnum = pgEnum("notification_type", [
  "escalation",
  "lead",
  "appointment",
  "system",
]);

export const label = pgTable(
  "label",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text().notNull(),
    // Design-token name: primary | destructive | warning | success | chart-N
    color: text().notNull().default("primary"),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("label_workspace_name_idx").on(t.workspaceId, t.name),
    // Target of conversation_label's tenant-qualified FK.
    unique("label_id_workspace_unique").on(t.id, t.workspaceId),
  ],
);

export const conversationLabel = pgTable(
  "conversation_label",
  {
    conversationId: text().notNull(),
    labelId: text().notNull(),
    // Denormalized tenant key so every query can filter by workspace first.
    // The composite FKs below force conversation and label into this workspace.
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.conversationId, t.labelId] }),
    foreignKey({
      name: "conversation_label_conversation_workspace_fk",
      columns: [t.conversationId, t.workspaceId],
      foreignColumns: [conversation.id, conversation.workspaceId],
    }).onDelete("cascade"),
    foreignKey({
      name: "conversation_label_label_workspace_fk",
      columns: [t.labelId, t.workspaceId],
      foreignColumns: [label.id, label.workspaceId],
    }).onDelete("cascade"),
    index("conversation_label_workspace_label_idx").on(
      t.workspaceId,
      t.labelId,
    ),
    index("conversation_label_label_idx").on(t.labelId),
  ],
);

export const cannedResponse = pgTable(
  "canned_response",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    title: text().notNull(),
    body: text().notNull(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    // One title per workspace; replaces the advisory-lock check (issue #160).
    uniqueIndex("canned_response_workspace_title_idx").on(
      t.workspaceId,
      t.title,
    ),
  ],
);

export const notification = pgTable(
  "notification",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    type: notificationTypeEnum().notNull(),
    title: text().notNull(),
    body: text(),
    // Deep-link target, e.g. a conversation id.
    resourceRef: text(),
    /**
     * The contact this is about, written when its conversation is deleted
     * (retention, agent delete) so a contact erase still finds it (#1027).
     */
    contactId: text().references(() => contact.id, { onDelete: "set null" }),
    /**
     * Legacy workspace-wide read mark (before issue #160). No longer written:
     * read state is per user in `notification_read`; a row marked here stays
     * read for everyone.
     */
    readAt: timestamp(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    index("notification_workspace_read_created_idx").on(
      t.workspaceId,
      t.readAt,
      t.createdAt,
    ),
    index("notification_contact_idx").on(t.contactId),
    // Target of notification_read's tenant-qualified FK.
    unique("notification_id_workspace_unique").on(t.id, t.workspaceId),
  ],
);

/** Per-user read state of a workspace notification (issue #160). */
export const notificationRead = pgTable(
  "notification_read",
  {
    notificationId: text().notNull(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // Denormalized tenant key; the composite FK keeps it the notification's.
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    readAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.notificationId, t.userId] }),
    foreignKey({
      name: "notification_read_notification_workspace_fk",
      columns: [t.notificationId, t.workspaceId],
      foreignColumns: [notification.id, notification.workspaceId],
    }).onDelete("cascade"),
    index("notification_read_user_workspace_idx").on(t.userId, t.workspaceId),
  ],
);

/**
 * Inbox auto-translate (issue #516): one message in one language. A customer
 * message's row is its machine translation into a staff member's language
 * (`isOriginal` false). A translated staff reply's row is what the staff
 * member typed (`isOriginal` true), while `message.content` holds the
 * translation the customer received. `messageLanguage` is the language of
 * `message.content` (detected for customer messages), null when unknown.
 * The composite FK keeps the row in its conversation's workspace.
 */
export const messageTranslation = pgTable(
  "message_translation",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    conversationId: text().notNull(),
    messageId: text()
      .notNull()
      .references(() => message.id, { onDelete: "cascade" }),
    language: text().notNull(),
    messageLanguage: text(),
    content: text().notNull(),
    isOriginal: boolean().notNull().default(false),
    // The model that translated (an AI cost event carries its usage).
    model: text().notNull(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "message_translation_conversation_workspace_fk",
      columns: [t.conversationId, t.workspaceId],
      foreignColumns: [conversation.id, conversation.workspaceId],
    }).onDelete("cascade"),
    uniqueIndex("message_translation_message_language_idx").on(
      t.messageId,
      t.language,
    ),
    index("message_translation_conversation_idx").on(
      t.workspaceId,
      t.conversationId,
    ),
  ],
);

export const labelRelations = relations(label, ({ many, one }) => ({
  workspace: one(organization, {
    fields: [label.workspaceId],
    references: [organization.id],
  }),
  conversations: many(conversationLabel),
}));

export const conversationLabelRelations = relations(
  conversationLabel,
  ({ one }) => ({
    conversation: one(conversation, {
      fields: [conversationLabel.conversationId],
      references: [conversation.id],
    }),
    label: one(label, {
      fields: [conversationLabel.labelId],
      references: [label.id],
    }),
  }),
);

// Merged by drizzle into conversation's relations; declared here so
// conversations.ts does not import this file (no module cycle).
export const conversationInboxRelations = relations(
  conversation,
  ({ many }) => ({
    labels: many(conversationLabel),
  }),
);

export const insertLabelSchema = createInsertSchema(label);
export const selectLabelSchema = createSelectSchema(label);
export const updateLabelSchema = createUpdateSchema(label);

export const insertConversationLabelSchema =
  createInsertSchema(conversationLabel);
export const selectConversationLabelSchema =
  createSelectSchema(conversationLabel);

export const insertCannedResponseSchema = createInsertSchema(cannedResponse);
export const selectCannedResponseSchema = createSelectSchema(cannedResponse);
export const updateCannedResponseSchema = createUpdateSchema(cannedResponse);

export const insertNotificationSchema = createInsertSchema(notification);
export const selectNotificationSchema = createSelectSchema(notification);
export const selectNotificationReadSchema =
  createSelectSchema(notificationRead);

export type SelectLabel = z.infer<typeof selectLabelSchema>;
export type SelectConversationLabel = z.infer<
  typeof selectConversationLabelSchema
>;
export type SelectCannedResponse = z.infer<typeof selectCannedResponseSchema>;
export type SelectNotification = z.infer<typeof selectNotificationSchema>;
export type SelectNotificationRead = z.infer<
  typeof selectNotificationReadSchema
>;
