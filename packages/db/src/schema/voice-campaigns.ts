import { relations, sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { generateId } from "@workspace/shared/utils";

import { organization, user } from "./auth";
import { contact } from "./conversations";
import { voiceCall, voiceNumber } from "./voice";

/**
 * Outbound AI call campaigns (issue #530): the agent behind one of the
 * workspace's numbers calls each contact of a segment that has a phone
 * number, only inside the campaign's calling hours and days, retrying an
 * unanswered call up to `maxAttempts` times. Contacts who opted out on any
 * channel are never called. Each call is a `voice_call` (direction
 * `outbound`) billed against the plan's minutes like an inbound one.
 */

// `running` = contacts are called; `completed` = every contact finished;
// `cancelled` = stopped by staff; `failed` = stopped by the system (see
// `status_reason`, e.g. `providers_unavailable`, `no_minutes`).
export const voiceCampaignStatusEnum = pgEnum("voice_campaign_status", [
  "running",
  "completed",
  "cancelled",
  "failed",
]);

export const voiceCampaign = pgTable(
  "voice_campaign",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** What counts as done, in the owner's words (e.g. "books a visit"). */
    goal: text().notNull(),
    /** The owner's first sentence, spoken when the contact answers. */
    openingText: text().notNull(),
    // The number calls come from; its agent talks. Tenant-qualified below.
    voiceNumberId: text(),
    // Resolved when the campaign starts; null once the segment is deleted.
    segmentId: text(),
    /** Calls per contact, the first one included. */
    maxAttempts: integer().notNull(),
    /** Wait after an unanswered call before the next attempt. */
    retryAfterMinutes: integer().notNull(),
    /** Local hours calls may start in: `callingStart` <= hour < `callingEnd`. */
    callingStart: integer().notNull().default(9),
    callingEnd: integer().notNull().default(21),
    /** Local weekdays calls may start on (0 = Sunday). */
    callingDays: integer().array().notNull(),
    timezone: text().notNull().default("Asia/Riyadh"),
    status: voiceCampaignStatusEnum().notNull().default("running"),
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
      name: "voice_campaign_number_fk",
      columns: [t.voiceNumberId],
      foreignColumns: [voiceNumber.id],
    }).onDelete("set null"),
    unique("voice_campaign_id_workspace_unique").on(t.id, t.workspaceId),
    index("voice_campaign_workspace_created_idx").on(
      t.workspaceId,
      t.createdAt,
    ),
    index("voice_campaign_status_started_idx").on(t.status, t.startedAt),
    index("voice_campaign_number_idx").on(t.voiceNumberId),
    index("voice_campaign_segment_idx").on(t.segmentId),
    index("voice_campaign_created_by_idx").on(t.createdBy),
    check(
      "voice_campaign_limits_check",
      sql`${t.maxAttempts} between 1 and 5 and ${t.retryAfterMinutes} between 15 and 10080 and ${t.callingStart} between 0 and 23 and ${t.callingEnd} between 1 and 24 and ${t.callingStart} < ${t.callingEnd} and cardinality(${t.callingDays}) between 1 and 7`,
    ),
  ],
);

// `queued` = waiting for `next_call_at` (first call or a retry); `calling`
// = a call is placed or live; the rest are final results: `goal_reached`,
// `follow_up` (answered, the goal is still open: a person follows up),
// `answered` (answered, declined or nothing to follow up), `no_answer`
// (every attempt unanswered), `opted_out`, `skipped` (never called, e.g.
// opted out before), `stopped` (the campaign was cancelled or failed).
export const voiceCampaignContactStatusEnum = pgEnum(
  "voice_campaign_contact_status",
  [
    "queued",
    "calling",
    "goal_reached",
    "follow_up",
    "answered",
    "no_answer",
    "opted_out",
    "skipped",
    "stopped",
  ],
);

export const voiceCampaignContact = pgTable(
  "voice_campaign_contact",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    campaignId: text().notNull(),
    contactId: text().notNull(),
    /** E.164 number called, as it was when the campaign started. */
    phone: text().notNull(),
    status: voiceCampaignContactStatusEnum().notNull().default("queued"),
    /** Why it ended (e.g. `contact_opted_out`, `declined`, `busy`). */
    statusReason: text(),
    /** Calls placed so far. */
    attempts: integer().notNull().default(0),
    /** Whether any call to the contact was answered. */
    answered: boolean().notNull().default(false),
    /** Next call (queued), or when a live call counts as lost (calling). */
    nextCallAt: timestamp().notNull(),
    lastCallId: text().references(() => voiceCall.id, {
      onDelete: "set null",
    }),
    lastCalledAt: timestamp(),
    completedAt: timestamp(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    foreignKey({
      name: "voice_campaign_contact_contact_workspace_fk",
      columns: [t.contactId, t.workspaceId],
      foreignColumns: [contact.id, contact.workspaceId],
    }).onDelete("cascade"),
    foreignKey({
      name: "voice_campaign_contact_campaign_workspace_fk",
      columns: [t.campaignId, t.workspaceId],
      foreignColumns: [voiceCampaign.id, voiceCampaign.workspaceId],
    }).onDelete("cascade"),
    // One row per contact per campaign: starting twice calls nobody twice.
    uniqueIndex("voice_campaign_contact_campaign_contact_idx").on(
      t.campaignId,
      t.contactId,
    ),
    // The worker's scan for due contacts.
    index("voice_campaign_contact_status_next_idx").on(t.status, t.nextCallAt),
    index("voice_campaign_contact_campaign_status_idx").on(
      t.campaignId,
      t.status,
    ),
    index("voice_campaign_contact_contact_idx").on(t.contactId),
    uniqueIndex("voice_campaign_contact_last_call_idx").on(t.lastCallId),
    check("voice_campaign_contact_attempts_check", sql`${t.attempts} >= 0`),
  ],
);

/**
 * A contact's consent to business-initiated calls (issue #530), from their
 * latest request on a call ("stop calling me") or a staff change. Opt-outs
 * of the other channels (`whatsapp_opt_out`, `channel_opt_out`) block calls
 * too; this one is the voice channel's own. One row per contact.
 */
export const voiceOptOut = pgTable(
  "voice_opt_out",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    contactId: text().notNull(),
    optedOut: boolean().notNull().default(true),
    eventAt: timestamp().notNull(),
    /** `call` (said on a call) or `staff`. */
    source: text().notNull(),
    callId: text().references(() => voiceCall.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    foreignKey({
      name: "voice_opt_out_contact_workspace_fk",
      columns: [t.contactId, t.workspaceId],
      foreignColumns: [contact.id, contact.workspaceId],
    }).onDelete("cascade"),
    uniqueIndex("voice_opt_out_workspace_contact_idx").on(
      t.workspaceId,
      t.contactId,
    ),
    index("voice_opt_out_contact_idx").on(t.contactId),
    index("voice_opt_out_call_idx").on(t.callId),
  ],
);

export const voiceCampaignRelations = relations(
  voiceCampaign,
  ({ one, many }) => ({
    workspace: one(organization, {
      fields: [voiceCampaign.workspaceId],
      references: [organization.id],
    }),
    number: one(voiceNumber, {
      fields: [voiceCampaign.voiceNumberId],
      references: [voiceNumber.id],
    }),
    contacts: many(voiceCampaignContact),
  }),
);

export const voiceCampaignContactRelations = relations(
  voiceCampaignContact,
  ({ one }) => ({
    campaign: one(voiceCampaign, {
      fields: [voiceCampaignContact.campaignId],
      references: [voiceCampaign.id],
    }),
    contact: one(contact, {
      fields: [voiceCampaignContact.contactId],
      references: [contact.id],
    }),
    lastCall: one(voiceCall, {
      fields: [voiceCampaignContact.lastCallId],
      references: [voiceCall.id],
    }),
  }),
);
