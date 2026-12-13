import { relations, sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { generateId } from "@workspace/shared/utils";

import { agent } from "./agents";
import { organization, user } from "./auth";
import { channelConnectionStatusEnum } from "./channels";
import { contact, conversation } from "./conversations";

/**
 * A workspace's phone number answered by an AI agent (issue #526). The
 * number reaches the app through a SIP trunk or telephony provider
 * (`provider`, chosen in #481); calls to it are routed ONLY by the dialled
 * number, which is unique platform-wide. No provider secret is stored here.
 *
 * Ownership (#751): a number is `pending` until proven (provisioned on our
 * provider account, or a one-time code sent to it). Routing ignores pending
 * numbers, and an unproven claim expires so it cannot squat the number.
 */
export const voiceNumber = pgTable(
  "voice_number",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // Agent that answers calls to this number.
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    // E.164, e.g. +966112345678.
    phoneNumber: text().notNull(),
    // Telephony route the number arrives through, e.g. "sip".
    provider: text().notNull(),
    status: channelConnectionStatusEnum().notNull().default("pending"),
    // Set once ownership is proven; routing requires it.
    verifiedAt: timestamp(),
    // "provisioned" (our provider account) or "code" (sent to the number).
    verificationMethod: text(),
    // SHA-256 of the pending one-time code; cleared once proven.
    verificationCodeHash: text(),
    verificationSentAt: timestamp(),
    // An unproven claim frees the number after this.
    verificationExpiresAt: timestamp(),
    verificationAttempts: integer().notNull().default(0),
    // Issue #529: record calls (off by default). On, callers hear a
    // recording notice first and the audio is kept with the call's thread.
    recordCalls: boolean().notNull().default(false),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    // A dialled number routes to exactly one workspace.
    uniqueIndex("voice_number_phone_idx").on(t.phoneNumber),
    index("voice_number_workspace_idx").on(t.workspaceId),
  ],
);

export const voiceNumberRelations = relations(voiceNumber, ({ one }) => ({
  workspace: one(organization, {
    fields: [voiceNumber.workspaceId],
    references: [organization.id],
  }),
  agent: one(agent, {
    fields: [voiceNumber.agentId],
    references: [agent.id],
  }),
}));

// `ringing` = offered, not answered yet; `in_progress` = answered;
// `completed` = hung up after an answer; `rejected` = not answered (no
// minutes left, number disabled); `failed` = dropped by an error.
export const voiceCallStatusEnum = pgEnum("voice_call_status", [
  "ringing",
  "in_progress",
  "completed",
  "rejected",
  "failed",
]);

/**
 * One phone call (issue #526): its status, duration and the minutes it
 * bills against the plan. The transcript lives in `conversation`.
 */
export const voiceCall = pgTable(
  "voice_call",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // The number keeps its calls' history when it is disconnected.
    voiceNumberId: text().references(() => voiceNumber.id, {
      onDelete: "set null",
    }),
    conversationId: text().references(() => conversation.id, {
      onDelete: "set null",
    }),
    contactId: text().references(() => contact.id, { onDelete: "set null" }),
    direction: text().notNull().default("inbound"),
    // The provider's call id (SIP Call-ID or similar), unique per provider.
    provider: text().notNull(),
    providerCallId: text().notNull(),
    fromNumber: text().notNull(),
    toNumber: text().notNull(),
    status: voiceCallStatusEnum().notNull().default("ringing"),
    endReason: text(),
    startedAt: timestamp().notNull().defaultNow(),
    answeredAt: timestamp(),
    endedAt: timestamp(),
    // Seconds from answer to hang-up; 0 for an unanswered call.
    durationSeconds: integer().notNull().default(0),
    // Plan minutes reserved when answered: the call's longest duration,
    // counted against the plan while it is in progress.
    allowedMinutes: integer().notNull().default(0),
    // Whole minutes billed (rounded up), counted against the plan.
    billedMinutes: integer().notNull().default(0),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    // A redelivered call event never starts a second call.
    uniqueIndex("voice_call_provider_call_idx").on(
      t.provider,
      t.providerCallId,
    ),
    index("voice_call_workspace_started_idx").on(t.workspaceId, t.startedAt),
    index("voice_call_conversation_idx").on(t.conversationId),
    check(
      "voice_call_usage_check",
      sql`${t.durationSeconds} >= 0 and ${t.billedMinutes} >= 0 and ${t.allowedMinutes} >= 0`,
    ),
  ],
);

export const voiceCallRelations = relations(voiceCall, ({ one }) => ({
  workspace: one(organization, {
    fields: [voiceCall.workspaceId],
    references: [organization.id],
  }),
  number: one(voiceNumber, {
    fields: [voiceCall.voiceNumberId],
    references: [voiceNumber.id],
  }),
  conversation: one(conversation, {
    fields: [voiceCall.conversationId],
    references: [conversation.id],
  }),
}));
