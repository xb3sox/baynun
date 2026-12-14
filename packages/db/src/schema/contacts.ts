import { relations } from "drizzle-orm";
import {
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
import { organization, user } from "./auth";
import { contact, conversation } from "./conversations";

import type * as z from "zod";

/**
 * Contacts (issue #480): owner-defined custom fields, staff notes and saved
 * segments. Every row carries its workspace; child rows reach their contact
 * through a tenant-qualified composite FK, so a note can never point at
 * another workspace's contact.
 */

export const contactFieldTypeEnum = pgEnum("contact_field_type", [
  "text",
  "number",
  "date",
  "select",
]);

/** A custom field the workspace defines for its contacts. */
export const contactField = pgTable(
  "contact_field",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // Stable key: the JSON key in `contact.custom_fields` and the CSV column.
    key: text().notNull(),
    label: text().notNull(),
    type: contactFieldTypeEnum().notNull().default("text"),
    // Allowed values of a `select` field; empty for the other types.
    options: jsonb().$type<string[]>().notNull().default([]),
    position: integer().notNull().default(0),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("contact_field_workspace_key_idx").on(t.workspaceId, t.key),
    unique("contact_field_id_workspace_unique").on(t.id, t.workspaceId),
  ],
);

/** An internal staff note on a contact; never shown to the customer. */
export const contactNote = pgTable(
  "contact_note",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    contactId: text().notNull(),
    authorUserId: text().references(() => user.id, { onDelete: "set null" }),
    body: text().notNull(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "contact_note_contact_workspace_fk",
      columns: [t.contactId, t.workspaceId],
      foreignColumns: [contact.id, contact.workspaceId],
    }).onDelete("cascade"),
    index("contact_note_workspace_contact_created_idx").on(
      t.workspaceId,
      t.contactId,
      t.createdAt,
    ),
    index("contact_note_contact_idx").on(t.contactId),
    index("contact_note_author_idx").on(t.authorUserId),
  ],
);

/** One condition of a segment on a built-in or custom contact field. */
export interface ContactFieldCondition {
  key: string;
  op: "eq" | "contains" | "set" | "unset";
  value?: string;
}

/** A saved contact filter (segment). Every part is optional; parts AND. */
export interface ContactSegmentFilter {
  q?: string;
  channel?: NonNullable<(typeof contact.$inferSelect)["channel"]>;
  /** Contacts with a conversation carrying any of these labels. */
  labelIds?: string[];
  fields?: ContactFieldCondition[];
  /** WhatsApp consent: opted out on any connection, or not. */
  whatsappOptedOut?: boolean;
}

/** A saved contact filter: fields, labels and channel (issue #480). */
export const contactSegment = pgTable(
  "contact_segment",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text().notNull(),
    filter: jsonb().$type<ContactSegmentFilter>().notNull(),
    createdByUserId: text().references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("contact_segment_workspace_name_idx").on(t.workspaceId, t.name),
    index("contact_segment_created_by_idx").on(t.createdByUserId),
    // Target of tenant-qualified foreign keys (missions, #533).
    unique("contact_segment_id_workspace_unique").on(t.id, t.workspaceId),
  ],
);

/**
 * Per-contact memory (issue #603): a short reflection the worker writes
 * after a conversation with an identified contact (what happened, why, the
 * next step), read back into the prompt when the contact returns. Model
 * output about a person: personal data. One row per conversation; both FKs
 * are tenant-qualified and cascade, so a contact erase, a contact delete or
 * a retention sweep of the conversation removes it.
 */
export const contactMemory = pgTable(
  "contact_memory",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    contactId: text().notNull(),
    conversationId: text().notNull(),
    happened: text().notNull(),
    why: text().notNull(),
    nextStep: text().notNull(),
    model: text(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    foreignKey({
      name: "contact_memory_contact_workspace_fk",
      columns: [t.contactId, t.workspaceId],
      foreignColumns: [contact.id, contact.workspaceId],
    }).onDelete("cascade"),
    foreignKey({
      name: "contact_memory_conversation_workspace_fk",
      columns: [t.conversationId, t.workspaceId],
      foreignColumns: [conversation.id, conversation.workspaceId],
    }).onDelete("cascade"),
    uniqueIndex("contact_memory_conversation_idx").on(t.conversationId),
    index("contact_memory_workspace_contact_updated_idx").on(
      t.workspaceId,
      t.contactId,
      t.updatedAt,
    ),
    index("contact_memory_contact_idx").on(t.contactId),
  ],
);

/**
 * The workspace's widget identity secret (issue #514): the website signs its
 * user id with it (HMAC-SHA256) so the widget's identity can be trusted.
 * Stored only as a secrets-vault envelope; rotating replaces it, so every
 * signature made with the old one stops verifying.
 */
export const widgetIdentitySecret = pgTable("widget_identity_secret", {
  workspaceId: text()
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  secretEncrypted: text().notNull(),
  createdAt: timestamp().notNull().defaultNow(),
  rotatedAt: timestamp(),
});

export const contactFieldRelations = relations(contactField, ({ one }) => ({
  workspace: one(organization, {
    fields: [contactField.workspaceId],
    references: [organization.id],
  }),
}));

export const contactNoteRelations = relations(contactNote, ({ one }) => ({
  contact: one(contact, {
    fields: [contactNote.contactId],
    references: [contact.id],
  }),
  author: one(user, {
    fields: [contactNote.authorUserId],
    references: [user.id],
  }),
}));

export const contactSegmentRelations = relations(contactSegment, ({ one }) => ({
  workspace: one(organization, {
    fields: [contactSegment.workspaceId],
    references: [organization.id],
  }),
}));

export const insertContactFieldSchema = createInsertSchema(contactField);
export const selectContactFieldSchema = createSelectSchema(contactField);
export const updateContactFieldSchema = createUpdateSchema(contactField);

export const selectContactMemorySchema = createSelectSchema(contactMemory);

export const insertContactNoteSchema = createInsertSchema(contactNote);
export const selectContactNoteSchema = createSelectSchema(contactNote);

export const insertContactSegmentSchema = createInsertSchema(contactSegment);
export const selectContactSegmentSchema = createSelectSchema(contactSegment);

export type SelectContactField = z.infer<typeof selectContactFieldSchema>;
export type SelectContactMemory = z.infer<typeof selectContactMemorySchema>;
export type SelectContactNote = z.infer<typeof selectContactNoteSchema>;
export type SelectContactSegment = z.infer<typeof selectContactSegmentSchema>;
