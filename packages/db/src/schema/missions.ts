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

import { organization, user } from "./auth";
import { channelConnection, metaChannel, telegramChannel } from "./channels";
import { contact, message } from "./conversations";

/**
 * Missions (issue #533): the AI follows up with each contact of a segment
 * over days until a goal is reached (judged by the model on the contact's
 * replies), the contact opts out or declines, or the follow-up limit is hit.
 * On WhatsApp, opening and re-engagement messages are the mission's
 * approved template (the only kind allowed outside the 24h window); inside
 * the window the model drafts a free-form follow-up. Telegram, Messenger and
 * Instagram (issue #648) have no templates: the owner writes the opening
 * message (`opening_text`), and only chats that already wrote to the bot or
 * Page are followed up (Messenger and Instagram only inside Meta's 24h
 * window). With
 * approval on, drafts wait for staff before they go out. The worker runs it
 * on the existing `SKIP LOCKED` loop (ADR-008); every send is one
 * transaction guarded by the contact's attempt counter.
 */

// `running` = contacts are followed up; `completed` = every contact
// finished; `cancelled` = stopped by staff; `failed` = stopped by the
// system (see `status_reason`).
export const missionStatusEnum = pgEnum("mission_status", [
  "running",
  "completed",
  "cancelled",
  "failed",
]);

// Which messages wait for staff approval: none, only model drafts, or all.
export const missionApprovalEnum = pgEnum("mission_approval", [
  "none",
  "ai_drafts",
  "all",
]);

// Where the mission follows up: one target column per channel family.
export const missionChannelEnum = pgEnum("mission_channel", [
  "whatsapp",
  "telegram",
  "messenger",
  "instagram",
]);

export const mission = pgTable(
  "mission",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** What counts as done, in the owner's words (e.g. "books a visit"). */
    goal: text().notNull(),
    channel: missionChannelEnum().notNull().default("whatsapp"),
    // Tenant-qualified foreign keys below (number, bot, Page) and in the
    // migration (template, segment: `ON DELETE SET NULL (col)` is not
    // expressible in drizzle), so a mission never points at another
    // workspace's rows. Exactly the channel's target is set (check below).
    /** WhatsApp number (`channel = whatsapp`). */
    connectionId: text(),
    /** Telegram bot (`channel = telegram`). */
    telegramChannelId: text(),
    /** Facebook Page, and its Instagram account (`messenger`, `instagram`). */
    metaChannelId: text(),
    // WhatsApp only. Null once the template is deleted: the mission stops.
    templateId: text(),
    templateName: text(),
    templateLanguage: text(),
    /** The owner's opening message (Telegram, Messenger, Instagram). */
    openingText: text(),
    parameters: jsonb().$type<string[]>().notNull().default([]),
    // Resolved when the mission starts; null once the segment is deleted.
    segmentId: text(),
    /** Messages per contact, the first one included. */
    maxAttempts: integer().notNull(),
    /** Quiet time on the thread before the next follow-up. */
    followUpAfterHours: integer().notNull(),
    approval: missionApprovalEnum().notNull().default("none"),
    /** No sends from this local hour until `quietEnd` (equal = none). */
    quietStart: integer().notNull().default(21),
    quietEnd: integer().notNull().default(9),
    timezone: text().notNull().default("Asia/Riyadh"),
    status: missionStatusEnum().notNull().default("running"),
    statusReason: text(),
    startedAt: timestamp(),
    completedAt: timestamp(),
    contactCount: integer().notNull().default(0),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    foreignKey({
      name: "mission_connection_workspace_fk",
      columns: [t.connectionId, t.workspaceId],
      foreignColumns: [channelConnection.id, channelConnection.workspaceId],
    }).onDelete("cascade"),
    foreignKey({
      name: "mission_telegram_channel_workspace_fk",
      columns: [t.telegramChannelId, t.workspaceId],
      foreignColumns: [telegramChannel.id, telegramChannel.workspaceId],
    }).onDelete("cascade"),
    foreignKey({
      name: "mission_meta_channel_workspace_fk",
      columns: [t.metaChannelId, t.workspaceId],
      foreignColumns: [metaChannel.id, metaChannel.workspaceId],
    }).onDelete("cascade"),
    unique("mission_id_workspace_unique").on(t.id, t.workspaceId),
    index("mission_workspace_created_idx").on(t.workspaceId, t.createdAt),
    index("mission_status_started_idx").on(t.status, t.startedAt),
    index("mission_connection_idx").on(t.connectionId),
    index("mission_telegram_channel_idx").on(t.telegramChannelId),
    index("mission_meta_channel_idx").on(t.metaChannelId),
    index("mission_template_idx").on(t.templateId),
    index("mission_segment_idx").on(t.segmentId),
    index("mission_created_by_idx").on(t.createdBy),
    check(
      "mission_limits_check",
      sql`${t.maxAttempts} between 1 and 10 and ${t.followUpAfterHours} between 1 and 720 and ${t.quietStart} between 0 and 23 and ${t.quietEnd} between 0 and 23`,
    ),
    check(
      "mission_target_check",
      sql`(${t.channel} = 'whatsapp' and ${t.connectionId} is not null and ${t.templateName} is not null and ${t.templateLanguage} is not null and ${t.telegramChannelId} is null and ${t.metaChannelId} is null)
        or (${t.channel} = 'telegram' and ${t.telegramChannelId} is not null and ${t.openingText} is not null and ${t.connectionId} is null and ${t.metaChannelId} is null)
        or (${t.channel} in ('messenger', 'instagram') and ${t.metaChannelId} is not null and ${t.openingText} is not null and ${t.connectionId} is null and ${t.telegramChannelId} is null)`,
    ),
  ],
);

// `active` = waiting for `next_action_at` (send, follow up or judge a
// reply); `awaiting_approval` = a draft waits for staff; the rest are final:
// `goal_reached`, `declined` (the contact said no), `opted_out`,
// `limit_reached` (no goal after the last follow-up), `stopped` (staff
// rejected a draft or cancelled the mission), `skipped` (never messaged).
export const missionContactStatusEnum = pgEnum("mission_contact_status", [
  "active",
  "awaiting_approval",
  "goal_reached",
  "declined",
  "opted_out",
  "limit_reached",
  "stopped",
  "skipped",
]);

export const missionDraftKindEnum = pgEnum("mission_draft_kind", [
  "template",
  "text",
]);

export const missionContact = pgTable(
  "mission_contact",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    missionId: text().notNull(),
    contactId: text().notNull(),
    status: missionContactStatusEnum().notNull().default("active"),
    /** Why it ended (e.g. `contact_opted_out`, `template_unavailable`). */
    statusReason: text(),
    /** Messages sent so far. */
    attempts: integer().notNull().default(0),
    /** Model judgments that failed in a row; stops the contact at a cap. */
    judgeFailures: integer().notNull().default(0),
    nextActionAt: timestamp().notNull(),
    /** The next message, while it waits for approval (or once approved). */
    draftKind: missionDraftKindEnum(),
    draftText: text(),
    draftApproved: boolean().notNull().default(false),
    // `message` has no workspace column: the conversation (tenant-qualified
    // in the migration) is the workspace check; the message is its child.
    lastMessageId: text().references(() => message.id, {
      onDelete: "set null",
    }),
    conversationId: text(),
    lastSentAt: timestamp(),
    /**
     * Up to where the contact's replies on the number, bot or Page were read,
     * also once the row ended: a later mission goes on from here (#1120).
     */
    evaluatedAt: timestamp(),
    completedAt: timestamp(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    // Tenant-qualified: never another workspace's contact; erasing the
    // contact removes its mission rows.
    foreignKey({
      name: "mission_contact_contact_workspace_fk",
      columns: [t.contactId, t.workspaceId],
      foreignColumns: [contact.id, contact.workspaceId],
    }).onDelete("cascade"),
    foreignKey({
      name: "mission_contact_mission_workspace_fk",
      columns: [t.missionId, t.workspaceId],
      foreignColumns: [mission.id, mission.workspaceId],
    }).onDelete("cascade"),
    // One row per contact per mission: starting twice adds nobody twice.
    uniqueIndex("mission_contact_mission_contact_idx").on(
      t.missionId,
      t.contactId,
    ),
    // The worker's scan for due contacts.
    index("mission_contact_status_next_idx").on(t.status, t.nextActionAt),
    index("mission_contact_mission_status_idx").on(t.missionId, t.status),
    index("mission_contact_workspace_contact_idx").on(
      t.workspaceId,
      t.contactId,
    ),
    index("mission_contact_contact_idx").on(t.contactId),
    index("mission_contact_message_idx").on(t.lastMessageId),
    index("mission_contact_conversation_idx").on(t.conversationId),
    check("mission_contact_attempts_check", sql`${t.attempts} >= 0`),
  ],
);

export const missionRelations = relations(mission, ({ one, many }) => ({
  workspace: one(organization, {
    fields: [mission.workspaceId],
    references: [organization.id],
  }),
  connection: one(channelConnection, {
    fields: [mission.connectionId],
    references: [channelConnection.id],
  }),
  contacts: many(missionContact),
}));

export const missionContactRelations = relations(missionContact, ({ one }) => ({
  mission: one(mission, {
    fields: [missionContact.missionId],
    references: [mission.id],
  }),
  contact: one(contact, {
    fields: [missionContact.contactId],
    references: [contact.id],
  }),
}));
