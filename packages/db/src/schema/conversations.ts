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
  real,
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
import { agent } from "./agents";
import { organization, team, user } from "./auth";
import { dataSource, documentChunk } from "./knowledge";

import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type * as z from "zod";

// `closed` is the terminal (resolved) state; existing rows keep their value.
export const conversationStatusEnum = pgEnum("conversation_status", [
  "active",
  "escalated",
  "closed",
  "waiting",
  "human_handling",
]);

export const conversationChannelEnum = pgEnum("conversation_channel", [
  "playground",
  "widget",
  "hosted",
  "api",
  "whatsapp",
  "email",
  // Any Chatwoot inbox, answered through a Chatwoot Agent Bot (issue #525).
  "chatwoot",
  "telegram",
  // Facebook Page and Instagram professional account DMs (issue #107).
  "messenger",
  "instagram",
  // Inbound phone calls answered by the agent (issue #526).
  "voice",
]);

// Who is answering the visitor: the AI agent or a staff member (built-in inbox).
export const conversationHandlingModeEnum = pgEnum(
  "conversation_handling_mode",
  ["ai", "human"],
);

export const conversationPriorityEnum = pgEnum("conversation_priority", [
  "urgent",
  "high",
  "normal",
  "low",
]);

// `human` = staff reply sent to the visitor; `note` = internal staff note never
// shown to the visitor; `system` = state-change event (handoff, resolve, ...).
export const messageSenderTypeEnum = pgEnum("message_sender_type", [
  "visitor",
  "agent",
  "human",
  "note",
  "system",
]);

// Channel delivery lifecycle: pending → sent → delivered → read, or failed.
export const messageDeliveryStatusEnum = pgEnum("message_delivery_status", [
  "pending",
  "sent",
  "delivered",
  "read",
  "failed",
]);

export const feedbackRatingEnum = pgEnum("feedback_rating", ["up", "down"]);

/** Conversation sentiment the analysis job extracts (issue #477). */
export const CONVERSATION_SENTIMENTS = [
  "positive",
  "neutral",
  "negative",
] as const;

export type ConversationSentiment = (typeof CONVERSATION_SENTIMENTS)[number];

export const conversationSentimentEnum = pgEnum(
  "conversation_sentiment",
  CONVERSATION_SENTIMENTS,
);

/**
 * How a conversation ended (issue #607), as the analysis job judged it:
 * the customer's issue was answered (`resolved`), they left their details
 * (`lead`), asked for an appointment (`booked`), a person took part
 * (`escalated`), the business still owes them an answer (`unresolved`), or
 * it is still going on (`ongoing`).
 */
export const CONVERSATION_OUTCOMES = [
  "resolved",
  "lead",
  "booked",
  "escalated",
  "unresolved",
  "ongoing",
] as const;

export type ConversationOutcome = (typeof CONVERSATION_OUTCOMES)[number];

export const conversationOutcomeEnum = pgEnum(
  "conversation_outcome",
  CONVERSATION_OUTCOMES,
);

/** A custom field's extracted value, kept with the field's name at the time. */
export interface ConversationAnalysisFieldValue {
  name: string;
  value: string | number | null;
}

/**
 * The procedure a conversation follows (issue #476): which one, the step the
 * agent is on (1-based) and the name and step count when it was last
 * updated, so the inbox can show it after the procedure is edited.
 */
export interface ConversationProcedureState {
  procedureId: string;
  name: string;
  step: number;
  stepCount: number;
  status: "active" | "completed";
  updatedAt: string;
  /**
   * When the turn in which `step` became current started (ISO): the step's
   * tool called on the conversation since then counts as run, in later
   * turns too, so it is never called twice. Absent: `updatedAt`.
   */
  stepSince?: string;
}

/**
 * The flow a conversation runs (issue #494): which one, the node waiting
 * for the visitor's answer and the answers saved so far. Only `waiting`
 * holds the conversation; the other statuses record how the run ended.
 */
export interface ConversationFlowState {
  flowId: string;
  name: string;
  /** The `buttons` or `question` node waiting for an answer (else the last). */
  nodeId: string;
  status: "waiting" | "completed" | "handed_back" | "handed_off";
  /** Saved answers and action results, by variable name. */
  variables: Record<string, string>;
  /** Invalid answers given to the waiting question so far. */
  retries?: number;
  updatedAt: string;
}

export interface ConversationMetadata {
  procedure?: ConversationProcedureState | null;
  flow?: ConversationFlowState | null;
}

export const unresolvedInquiryStatusEnum = pgEnum("unresolved_inquiry_status", [
  "open",
  "resolved",
  "dismissed",
]);

export const contact = pgTable(
  "contact",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text(),
    phone: text(),
    email: text(),
    visitorId: text(),
    channel: conversationChannelEnum(),
    // The email came from a trusted source (the email channel's sender, a
    // staff edit or an import), not a visitor's self-report. Only a trusted
    // address identifies the contact across channels (issue #480).
    emailTrusted: boolean().notNull().default(false),
    // The website's own user id, from a signed widget identity (issue #514).
    // Only a verified signature sets it; it identifies the logged-in user.
    externalId: text(),
    // Values of the workspace's custom contact fields, keyed by field key.
    customFields: jsonb()
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    // One contact per (workspace, phone): arbitrates concurrent WhatsApp
    // find-or-create. NULL phones (widget contacts) stay distinct.
    uniqueIndex("contact_workspace_phone_idx").on(t.workspaceId, t.phone),
    index("contact_workspace_email_idx").on(t.workspaceId, t.email),
    // One contact per trusted address: email channel, imports and staff
    // edits all resolve the same person to the same row (issue #480).
    uniqueIndex("contact_workspace_trusted_email_idx")
      .on(t.workspaceId, t.email)
      .where(sql`${t.emailTrusted}`),
    // One contact per verified website user (issue #514).
    uniqueIndex("contact_workspace_external_id_idx")
      .on(t.workspaceId, t.externalId)
      .where(sql`${t.externalId} IS NOT NULL`),
    index("contact_workspace_created_idx").on(t.workspaceId, t.createdAt),
    index("contact_workspace_visitor_idx").on(t.workspaceId, t.visitorId),
    // Target of conversation's (contact_id, workspace_id) tenant FK.
    unique("contact_id_workspace_unique").on(t.id, t.workspaceId),
  ],
);

/**
 * Workspace-defined inbox statuses (issue #518), beside the handoff status
 * (`conversation.status`, owned by the state machine): staff track their own
 * workflow ("Awaiting payment", "On hold") and filter the inbox by it.
 */
export const customStatus = pgTable(
  "custom_status",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text().notNull(),
    // Design-token name, as for labels: primary | destructive | warning | ...
    color: text().notNull().default("primary"),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("custom_status_workspace_name_idx").on(t.workspaceId, t.name),
    // Target of conversation's (custom_status_id, workspace_id) tenant FK.
    unique("custom_status_id_workspace_unique").on(t.id, t.workspaceId),
  ],
);

export const messageAttachment = pgTable(
  "message_attachment",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    conversationId: text()
      .notNull()
      .references(() => conversation.id, { onDelete: "cascade" }),
    messageId: text().references(() => message.id, { onDelete: "set null" }),
    filename: text().notNull(),
    mimeType: text().notNull(),
    sizeBytes: integer().notNull(),
    sha256: text().notNull(),
    storagePath: text().notNull(),
    visionSummary: text(),
    forwardedToChatwootAt: timestamp(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    index("message_attachment_workspace_conv_idx").on(
      t.workspaceId,
      t.conversationId,
    ),
    index("message_attachment_message_idx").on(t.messageId),
  ],
);

export const conversation = pgTable(
  "conversation",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    visitorId: text().notNull(),
    status: conversationStatusEnum().notNull().default("active"),
    channel: conversationChannelEnum().notNull().default("playground"),
    leadCaptured: boolean().notNull().default(false),
    escalatedTo: text(),
    handlingMode: conversationHandlingModeEnum().notNull().default("ai"),
    priority: conversationPriorityEnum().notNull().default("normal"),
    assignedUserId: text().references(() => user.id, { onDelete: "set null" }),
    // Inbox team queue (issue #478). Same-workspace is also enforced by the
    // hand-written composite FK conversation_team_workspace_fk.
    teamId: text().references(() => team.id, { onDelete: "set null" }),
    // Same-workspace is also enforced by the hand-written composite FK
    // conversation_contact_workspace_fk (ON DELETE SET NULL (contact_id)) in
    // migration 0025 — drizzle cannot express a column-list SET NULL.
    contactId: text().references(() => contact.id, { onDelete: "set null" }),
    // Child ticket (issue #518): the conversation it was split from. The
    // composite FK conversation_parent_workspace_fk keeps it in this
    // workspace; a child outlives its parent (ON DELETE SET NULL (column),
    // hand-written in migration 0068).
    parentConversationId: text().references(
      (): AnyPgColumn => conversation.id,
      {
        onDelete: "set null",
      },
    ),
    // Merged (issue #518): the conversation whose thread now shows this one's
    // history. Same-workspace and SET NULL as for the parent.
    mergedIntoId: text().references((): AnyPgColumn => conversation.id, {
      onDelete: "set null",
    }),
    mergedAt: timestamp(),
    // Workspace-defined status (issue #518); same-workspace is enforced by
    // conversation_custom_status_workspace_fk (migration 0068).
    customStatusId: text().references(() => customStatus.id, {
      onDelete: "set null",
    }),
    title: text(),
    escalationReason: text(),
    aiSummary: text(),
    aiSummaryAt: timestamp(),
    pinned: boolean().notNull().default(false),
    pinnedAt: timestamp(),
    // Inbound messages since staff last opened the thread (workspace-level).
    unreadCount: integer().notNull().default(0),
    // Visitor satisfaction (thumbs) given after the conversation was resolved;
    // one per conversation, the latest answer wins.
    csatRating: feedbackRatingEnum(),
    csatAt: timestamp(),
    // Issue #611: the workspace's own good (up) / bad (down) mark on the AI's
    // handling of the conversation; a marked conversation can become a test.
    ownerRating: feedbackRatingEnum(),
    ownerRatedAt: timestamp(),
    ownerRatedBy: text().references(() => user.id, { onDelete: "set null" }),
    // AI-side conversation state, e.g. the procedure being followed (#476).
    metadata: jsonb().$type<ConversationMetadata>(),
    lastMessageAt: timestamp().notNull().defaultNow(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index("conversation_workspace_agent_idx").on(t.workspaceId, t.agentId),
    index("conversation_visitor_idx").on(t.visitorId),
    index("conversation_workspace_status_last_msg_idx").on(
      t.workspaceId,
      t.status,
      t.lastMessageAt,
    ),
    index("conversation_workspace_handling_last_msg_idx").on(
      t.workspaceId,
      t.handlingMode,
      t.lastMessageAt,
    ),
    index("conversation_workspace_pinned_last_msg_idx").on(
      t.workspaceId,
      t.pinned,
      t.lastMessageAt,
    ),
    index("conversation_workspace_contact_last_msg_idx").on(
      t.workspaceId,
      t.contactId,
      t.lastMessageAt,
    ),
    index("conversation_workspace_assignee_last_msg_idx").on(
      t.workspaceId,
      t.assignedUserId,
      t.lastMessageAt,
    ),
    index("conversation_workspace_team_last_msg_idx").on(
      t.workspaceId,
      t.teamId,
      t.lastMessageAt,
    ),
    // Issue #607: the conversations that started in an Analytics period.
    index("conversation_workspace_created_idx").on(t.workspaceId, t.createdAt),
    // Retention sweep (issue #76): a workspace's oldest threads first.
    index("conversation_workspace_last_msg_idx").on(
      t.workspaceId,
      t.lastMessageAt,
    ),
    index("conversation_contact_idx").on(t.contactId),
    // The analysis job's scan for recently active conversations (#477).
    index("conversation_last_message_idx").on(t.lastMessageAt),
    index("conversation_assigned_user_idx").on(t.assignedUserId),
    index("conversation_team_idx").on(t.teamId),
    // Issue #518: the custom-status filter; a parent's child tickets and a
    // thread's merged conversations (and their FKs' delete checks).
    index("conversation_workspace_custom_status_last_msg_idx").on(
      t.workspaceId,
      t.customStatusId,
      t.lastMessageAt,
    ),
    index("conversation_parent_idx").on(t.parentConversationId),
    index("conversation_merged_into_idx").on(t.mergedIntoId),
    index("conversation_custom_status_idx").on(t.customStatusId),
    check(
      "conversation_not_own_parent_check",
      sql`${t.parentConversationId} <> ${t.id}`,
    ),
    check(
      "conversation_not_merged_into_self_check",
      sql`${t.mergedIntoId} <> ${t.id}`,
    ),
    // Target of tenant-qualified FKs (e.g. conversation_label).
    unique("conversation_id_workspace_unique").on(t.id, t.workspaceId),
  ],
);

export const message = pgTable(
  "message",
  {
    id: text().primaryKey().$defaultFn(generateId),
    conversationId: text()
      .notNull()
      .references(() => conversation.id, { onDelete: "cascade" }),
    senderType: messageSenderTypeEnum().notNull(),
    // Staff user id for `human`/`note` messages; provider sender id otherwise.
    senderRef: text(),
    content: text().notNull(),
    deliveryStatus: messageDeliveryStatusEnum().notNull().default("sent"),
    // Channel provider id (e.g. WhatsApp wamid); unique for webhook idempotency.
    providerMessageId: text(),
    // Channel-specific payload details, e.g. a WhatsApp media placeholder's
    // type and media id (the media itself is not downloaded).
    metadata: jsonb().$type<Record<string, unknown>>(),
    isRefusal: boolean().notNull().default(false),
    promptTokens: integer().notNull().default(0),
    completionTokens: integer().notNull().default(0),
    latencyMs: integer(),
    // Email outbox (appointment notices, issue #211): send attempts so far,
    // and when the next may start (UTC, database clock): the retry backoff,
    // or the lease of an attempt in flight. The sweep finds due rows through
    // `message_pending_delivery_idx` (pending rows only). On a handoff's
    // `system` message: the team's "customer is waiting" email (#1050).
    deliveryAttempts: integer().notNull().default(0),
    nextAttemptAt: timestamp(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    index("message_conversation_idx").on(t.conversationId),
    // Conversation reads (issue #44): `conversation_id = ? ORDER BY
    // created_at, id` with a `(created_at, id)` cursor and LIMIT walk this
    // index in order instead of sorting the whole conversation.
    index("message_conversation_created_id_idx").on(
      t.conversationId,
      t.createdAt,
      t.id,
    ),
    index("message_created_at_idx").on(t.createdAt),
    uniqueIndex("message_provider_message_id_idx").on(t.providerMessageId),
    // Outbox sweeper: finds undelivered messages without scanning history.
    index("message_pending_delivery_idx")
      .on(t.createdAt)
      .where(sql`${t.deliveryStatus} = 'pending'`),
  ],
);

export const messageSource = pgTable(
  "message_source",
  {
    id: text().primaryKey().$defaultFn(generateId),
    messageId: text()
      .notNull()
      .references(() => message.id, { onDelete: "cascade" }),
    chunkId: text().references(() => documentChunk.id, {
      onDelete: "set null",
    }),
    quotedContent: text().notNull(),
    similarityScore: real().notNull(),
    citationIndex: integer().notNull(),
  },
  (t) => [
    index("message_source_message_idx").on(t.messageId),
    index("message_source_chunk_idx").on(t.chunkId),
  ],
);

/**
 * Sentiment, intent, topic and custom fields of one conversation (issue
 * #477), written by the worker's analysis job. `analyzedThrough` is the
 * newest visitor or staff message the analysis read: a later visitor
 * message (or staff reply, while a follow-up is needed) makes it due again.
 * `nextAttemptAt` is the claim lease of a run in flight, or the backoff
 * after a failed one; `attempts` counts failures of the current revision.
 */
export const conversationAnalysis = pgTable(
  "conversation_analysis",
  {
    conversationId: text().primaryKey(),
    // Denormalized tenant key; the composite FK keeps it the conversation's.
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    sentiment: conversationSentimentEnum(),
    intent: text(),
    topic: text(),
    needsFollowUp: boolean().notNull().default(false),
    // Issue #607: how the conversation ended (null until analysed).
    outcome: conversationOutcomeEnum(),
    fields: jsonb().$type<Record<string, ConversationAnalysisFieldValue>>(),
    model: text(),
    analyzedThrough: timestamp(),
    analyzedAt: timestamp(),
    // Staff deleted this conversation's contact memory (issue #603): a
    // later re-analysis writes no reflection for it again.
    memoryForgotten: boolean().notNull().default(false),
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    foreignKey({
      name: "conversation_analysis_conversation_workspace_fk",
      columns: [t.conversationId, t.workspaceId],
      foreignColumns: [conversation.id, conversation.workspaceId],
    }).onDelete("cascade"),
    index("conversation_analysis_workspace_sentiment_idx").on(
      t.workspaceId,
      t.sentiment,
    ),
    index("conversation_analysis_workspace_follow_up_idx")
      .on(t.workspaceId)
      .where(sql`${t.needsFollowUp}`),
  ],
);

export const chatwootMapping = pgTable(
  "chatwoot_mapping",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    conversationId: text()
      .notNull()
      .references(() => conversation.id, { onDelete: "cascade" }),
    chatwootAccountId: text().notNull(),
    chatwootInboxId: text().notNull(),
    chatwootConversationId: text().notNull(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    index("chatwoot_mapping_workspace_idx").on(t.workspaceId),
    uniqueIndex("chatwoot_mapping_conversation_idx").on(t.conversationId),
  ],
);

export const webhookDelivery = pgTable(
  "webhook_delivery",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    provider: text().notNull(),
    deliveryId: text().notNull(),
    status: text().notNull().default("processed"),
    payloadHash: text().notNull(),
    receivedAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("webhook_delivery_provider_id_idx").on(
      t.workspaceId,
      t.provider,
      t.deliveryId,
    ),
    index("webhook_delivery_workspace_idx").on(t.workspaceId),
  ],
);

export const leadStatusEnum = pgEnum("lead_status", [
  "new",
  "contacted",
  "qualified",
  "converted",
  "lost",
]);

export const lead = pgTable(
  "lead",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    conversationId: text().references(() => conversation.id, {
      onDelete: "set null",
    }),
    // Same-workspace is enforced by the hand-written composite FK
    // lead_contact_workspace_fk (ON DELETE SET NULL (contact_id)).
    contactId: text().references(() => contact.id, { onDelete: "set null" }),
    visitorId: text().notNull(),
    name: text(),
    // Nullable: chat- and WhatsApp-captured leads may only have a phone.
    email: text(),
    phone: text(),
    company: text(),
    status: leadStatusEnum().notNull().default("new"),
    interest: text(),
    notes: text(),
    // Channel the lead came from.
    source: conversationChannelEnum().notNull().default("widget"),
    assignedUserId: text().references(() => user.id, { onDelete: "set null" }),
    metadata: jsonb().$type<Record<string, unknown>>(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index("lead_workspace_agent_idx").on(t.workspaceId, t.agentId),
    index("lead_conversation_idx").on(t.conversationId),
    index("lead_workspace_status_created_idx").on(
      t.workspaceId,
      t.status,
      t.createdAt,
    ),
    index("lead_workspace_created_idx").on(t.workspaceId, t.createdAt),
    index("lead_contact_idx").on(t.contactId),
    index("lead_assigned_user_idx").on(t.assignedUserId),
    check(
      "lead_has_identity_check",
      sql`${t.name} is not null or ${t.phone} is not null or ${t.email} is not null`,
    ),
  ],
);

export const messageFeedback = pgTable(
  "message_feedback",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    conversationId: text()
      .notNull()
      .references(() => conversation.id, { onDelete: "cascade" }),
    messageId: text()
      .notNull()
      .references(() => message.id, { onDelete: "cascade" }),
    rating: feedbackRatingEnum().notNull(),
    comment: text(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("message_feedback_message_idx").on(t.messageId),
    index("message_feedback_workspace_agent_idx").on(t.workspaceId, t.agentId),
    // Issue #607: a conversation's thumbs-down replies (resolution rate).
    index("message_feedback_conversation_idx").on(t.conversationId),
  ],
);

export const challengeDialectEnum = pgEnum("challenge_dialect", [
  "najdi",
  "hijazi",
  "arabizi",
  "other",
]);

/**
 * Dialect challenge scoreboard (issue #583): the platform owner's review of
 * one reply of the challenge agent. The dialect is tagged by hand; a reply
 * marked wrong counts as wrong instead of answered; the asker's words and
 * the reply are shown on the public page only with `hasConsent`. A reply
 * with no row counts under `other`, not wrong, not shown.
 */
export const challengeReview = pgTable("challenge_review", {
  messageId: text()
    .primaryKey()
    .references(() => message.id, { onDelete: "cascade" }),
  dialect: challengeDialectEnum().notNull().default("other"),
  isWrong: boolean().notNull().default(false),
  hasConsent: boolean().notNull().default(false),
  reviewedBy: text().references(() => user.id, { onDelete: "set null" }),
  updatedAt: timestamp().notNull().defaultNow(),
});

export const unresolvedInquiry = pgTable(
  "unresolved_inquiry",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    normalizedQuestion: text().notNull(),
    sampleQuestion: text().notNull(),
    occurrenceCount: integer().notNull().default(1),
    lastConversationId: text().references(() => conversation.id, {
      onDelete: "set null",
    }),
    /**
     * The contact this is about, written when its conversation is deleted
     * (retention, agent delete) so a contact erase still finds it (#1027).
     */
    contactId: text().references(() => contact.id, { onDelete: "set null" }),
    status: unresolvedInquiryStatusEnum().notNull().default("open"),
    resolvedSourceId: text().references(() => dataSource.id, {
      onDelete: "set null",
    }),
    lastSeenAt: timestamp().notNull().defaultNow(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("unresolved_inquiry_agent_question_idx").on(
      t.agentId,
      t.normalizedQuestion,
    ),
    index("unresolved_inquiry_workspace_agent_idx").on(
      t.workspaceId,
      t.agentId,
      t.status,
    ),
    index("unresolved_inquiry_contact_idx").on(t.contactId),
  ],
);

export const conversationRelations = relations(
  conversation,
  ({ many, one }) => ({
    workspace: one(organization, {
      fields: [conversation.workspaceId],
      references: [organization.id],
    }),
    agent: one(agent, {
      fields: [conversation.agentId],
      references: [agent.id],
    }),
    contact: one(contact, {
      fields: [conversation.contactId],
      references: [contact.id],
    }),
    assignedUser: one(user, {
      fields: [conversation.assignedUserId],
      references: [user.id],
    }),
    messages: many(message),
    attachments: many(messageAttachment),
  }),
);

export const conversationAnalysisRelations = relations(
  conversationAnalysis,
  ({ one }) => ({
    conversation: one(conversation, {
      fields: [conversationAnalysis.conversationId],
      references: [conversation.id],
    }),
  }),
);

export const contactRelations = relations(contact, ({ many, one }) => ({
  workspace: one(organization, {
    fields: [contact.workspaceId],
    references: [organization.id],
  }),
  conversations: many(conversation),
}));

export const messageRelations = relations(message, ({ many, one }) => ({
  conversation: one(conversation, {
    fields: [message.conversationId],
    references: [conversation.id],
  }),
  sources: many(messageSource),
  attachments: many(messageAttachment),
}));

export const messageAttachmentRelations = relations(
  messageAttachment,
  ({ one }) => ({
    workspace: one(organization, {
      fields: [messageAttachment.workspaceId],
      references: [organization.id],
    }),
    agent: one(agent, {
      fields: [messageAttachment.agentId],
      references: [agent.id],
    }),
    conversation: one(conversation, {
      fields: [messageAttachment.conversationId],
      references: [conversation.id],
    }),
    message: one(message, {
      fields: [messageAttachment.messageId],
      references: [message.id],
    }),
  }),
);

export const messageSourceRelations = relations(messageSource, ({ one }) => ({
  message: one(message, {
    fields: [messageSource.messageId],
    references: [message.id],
  }),
  chunk: one(documentChunk, {
    fields: [messageSource.chunkId],
    references: [documentChunk.id],
  }),
}));

export const insertCustomStatusSchema = createInsertSchema(customStatus);
export const selectCustomStatusSchema = createSelectSchema(customStatus);
export const updateCustomStatusSchema = createUpdateSchema(customStatus);

export const insertContactSchema = createInsertSchema(contact);
export const selectContactSchema = createSelectSchema(contact);
export const updateContactSchema = createUpdateSchema(contact);

export const insertConversationSchema = createInsertSchema(conversation);
export const selectConversationSchema = createSelectSchema(conversation);
export const updateConversationSchema = createUpdateSchema(conversation);

export const insertMessageSchema = createInsertSchema(message);
export const selectMessageSchema = createSelectSchema(message);

export const insertMessageSourceSchema = createInsertSchema(messageSource);
export const selectMessageSourceSchema = createSelectSchema(messageSource);

export const selectConversationAnalysisSchema =
  createSelectSchema(conversationAnalysis);

export const insertLeadSchema = createInsertSchema(lead);
export const selectLeadSchema = createSelectSchema(lead);

export const insertMessageFeedbackSchema = createInsertSchema(messageFeedback);
export const selectMessageFeedbackSchema = createSelectSchema(messageFeedback);

export const insertUnresolvedInquirySchema =
  createInsertSchema(unresolvedInquiry);
export const selectUnresolvedInquirySchema =
  createSelectSchema(unresolvedInquiry);

export const insertMessageAttachmentSchema =
  createInsertSchema(messageAttachment);
export const selectMessageAttachmentSchema =
  createSelectSchema(messageAttachment);

export type SelectCustomStatus = z.infer<typeof selectCustomStatusSchema>;
export type SelectContact = z.infer<typeof selectContactSchema>;
export type SelectConversation = z.infer<typeof selectConversationSchema>;
export type SelectMessage = z.infer<typeof selectMessageSchema>;
export type SelectMessageSource = z.infer<typeof selectMessageSourceSchema>;
export type SelectLead = z.infer<typeof selectLeadSchema>;
export type SelectMessageFeedback = z.infer<typeof selectMessageFeedbackSchema>;
export type SelectUnresolvedInquiry = z.infer<
  typeof selectUnresolvedInquirySchema
>;
export type SelectMessageAttachment = z.infer<
  typeof selectMessageAttachmentSchema
>;
