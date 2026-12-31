import { relations, sql } from "drizzle-orm";
import {
  bigint,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { generateId } from "@workspace/shared/utils";

import { createInsertSchema, createSelectSchema } from "../lib/zod";
import { agent } from "./agents";
import { organization, user } from "./auth";

import type * as z from "zod";

export const actorTypeEnum = pgEnum("actor_type", [
  "user",
  "system",
  "webhook",
]);

/**
 * Append-only, HMAC-chained audit log (#48). A trigger (migration `audit_append_only`)
 * rejects UPDATE and DELETE; the only delete path is the retention purge in
 * `packages/api/src/modules/audit/service.ts`, which exports first. There is
 * deliberately no foreign key on `workspace_id` or `actor_id`: rows (and the
 * ids they hash over) outlive the workspace and the user.
 */
export const auditEvent = pgTable(
  "audit_event",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text().notNull(),
    sequenceNumber: integer().notNull().default(0),
    prevHash: text()
      .notNull()
      .default(
        "0000000000000000000000000000000000000000000000000000000000000000",
      ),
    entryHash: text().notNull().default(""),
    actorType: actorTypeEnum().notNull().default("user"),
    actorId: text(),
    action: text().notNull(),
    resourceType: text().notNull(),
    resourceId: text().notNull(),
    ipAddress: text(),
    userAgent: text(),
    diff: jsonb().$type<Record<string, unknown>>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("audit_event_workspace_created_idx").on(t.workspaceId, t.createdAt),
    index("audit_event_resource_idx").on(
      t.workspaceId,
      t.resourceType,
      t.resourceId,
    ),
    uniqueIndex("audit_event_workspace_seq_idx").on(
      t.workspaceId,
      t.sequenceNumber,
    ),
  ],
);

export const workspaceAbuseConfig = pgTable("workspace_abuse_config", {
  workspaceId: text()
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  monthlySpendCapUsd: numeric({ precision: 10, scale: 4 }),
  ipRequestsPerMinute: integer(),
  sessionRequestsPerMinute: integer(),
  workspaceRequestsPerMinute: integer(),
  updatedBy: text().references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp().notNull().defaultNow(),
  updatedAt: timestamp()
    .notNull()
    .defaultNow()
    .$onUpdate(() => /* @__PURE__ */ new Date()),
});

/**
 * How the metered call ended: `completed` carries the provider's usage;
 * `aborted` (visitor disconnect, takeover, timeout) and `errored` carry an
 * estimate, since the provider bills the tokens it already processed.
 */
export const aiCostStatusEnum = pgEnum("ai_cost_status", [
  "completed",
  "aborted",
  "errored",
]);

export const aiCostEvent = pgTable(
  "ai_cost_event",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // Cleared, not cascaded, when the agent is deleted: spend is never given
    // back (trigger `ai_cost_event_agent_deleted`, migration 0116).
    agentId: text().references(() => agent.id, { onDelete: "cascade" }),
    model: text().notNull(),
    promptTokens: integer().notNull(),
    completionTokens: integer().notNull(),
    estimatedCostUsd: numeric({ precision: 10, scale: 6 }).notNull(),
    status: aiCostStatusEnum().notNull().default("completed"),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    index("ai_cost_event_workspace_created_idx").on(t.workspaceId, t.createdAt),
    // Platform-wide month totals (admin AI margins, #588): a range scan on
    // time that reads the workspace and cost from the index alone.
    index("ai_cost_event_created_workspace_cost_idx").on(
      t.createdAt,
      t.workspaceId,
      t.estimatedCostUsd,
    ),
    index("ai_cost_event_agent_idx").on(t.agentId),
  ],
);

/**
 * Usage of deleted conversations and messages (issue #1026), so deleting
 * content never gives quota back: the monthly counts add it to the live rows
 * (`countMonthlyUsage`). Written only by database triggers (migration 0116),
 * whichever path deletes. Counts per workspace and UTC month, nothing else:
 * no text, and no contact, conversation, agent or exact time, so contact
 * erase leaves it alone. It goes with the workspace.
 */
export const deletedUsage = pgTable(
  "deleted_usage",
  {
    // Database default: the triggers insert these rows.
    id: text()
      .primaryKey()
      .default(sql`gen_random_uuid()::text`),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // The UTC month of the replies, `YYYY-MM`.
    period: text().notNull(),
    // Conversations the AI answered that month (0 for a lone message).
    conversations: integer().notNull(),
    // Credits of the deleted replies (may be fractional: rounded when read).
    credits: numeric().notNull(),
  },
  (t) => [
    index("deleted_usage_workspace_period_idx").on(t.workspaceId, t.period),
  ],
);

/**
 * Charged WhatsApp template sends of deleted conversations and messages
 * (issue #1101), so deleting content never lowers the month's fees: the
 * billing page and the margin report add it to the live messages
 * (`countWhatsAppTemplates`). Written only by database triggers (migration
 * 0120), whichever path deletes. Counts per workspace, UTC month and template
 * category, nothing else: no text, name or number, and no contact or
 * conversation, so contact erase leaves it alone. It goes with the workspace.
 */
export const deletedTemplateSend = pgTable(
  "deleted_template_send",
  {
    // Database default: the triggers insert these rows.
    id: text()
      .primaryKey()
      .default(sql`gen_random_uuid()::text`),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // The UTC month the messages were sent in, `YYYY-MM`.
    period: text().notNull(),
    // Null when it was not known any more: charged as for a live message.
    category: text(),
    count: integer().notNull(),
  },
  (t) => [
    index("deleted_template_send_workspace_period_idx").on(
      t.workspaceId,
      t.period,
    ),
    // Platform-wide month totals (admin AI margins, #588).
    index("deleted_template_send_period_idx").on(t.period),
  ],
);

/**
 * AI margin alerts sent to the platform admins (#588): one row per UTC month
 * (`YYYY-MM`), kind and workspace (`workspace_margin`), or per month with no
 * workspace (`total_spend`, the platform-wide cap). The unique key (nulls not
 * distinct) makes each alert at most once per period across workers; a claim
 * whose email failed everywhere is deleted so the next pass retries, and one
 * still unsent (`sent_at` null) after 15 minutes, its worker gone, is sent
 * again.
 */
export const aiMarginAlert = pgTable(
  "ai_margin_alert",
  {
    id: text().primaryKey().$defaultFn(generateId),
    period: text().notNull(),
    kind: text().notNull(),
    workspaceId: text().references(() => organization.id, {
      onDelete: "cascade",
    }),
    /** When the email went out; null while a claim is in flight. */
    sentAt: timestamp(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    unique("ai_margin_alert_period_kind_workspace_unique")
      .on(t.period, t.kind, t.workspaceId)
      .nullsNotDistinct(),
    index("ai_margin_alert_workspace_idx").on(t.workspaceId),
  ],
);

/**
 * Weekly customer health digests sent to the platform admins (#586): one
 * row per ISO week (`YYYY-Www`, UTC), claimed before the email goes out and
 * stamped `sent_at` after, so several workers send it once. A claim whose
 * email failed everywhere is deleted so the next pass retries; one still
 * unsent after 15 minutes, its worker gone, is sent again. Platform-wide:
 * no workspace or personal data.
 */
export const healthDigest = pgTable("health_digest", {
  id: text().primaryKey().$defaultFn(generateId),
  period: text().notNull().unique("health_digest_period_unique"),
  /** When the email went out; null while a claim is in flight. */
  sentAt: timestamp(),
  createdAt: timestamp().notNull().defaultNow(),
});

/**
 * Shared fixed-window rate-limit counters (API limiter and Better Auth).
 * One row per scope + key + window start, so every app instance enforces the
 * same limit. Rows are disposable: expired ones are pruned opportunistically
 * on write (see `consumeRateLimitBuckets` in `@workspace/db/rate-limit`).
 */
export const rateLimitBucket = pgTable(
  "rate_limit_bucket",
  {
    scope: text().notNull(),
    key: text().notNull(),
    windowStartMs: bigint({ mode: "number" }).notNull(),
    count: integer().notNull().default(0),
    maxCount: integer().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.scope, t.key, t.windowStartMs] }),
    index("rate_limit_bucket_expires_at_idx").on(t.expiresAt),
  ],
);

/**
 * When a background worker last reported that every loop is moving (#1036).
 * One row (`id` = `worker`) that every worker instance overwrites about once
 * a minute, so it holds the newest beat of any healthy instance and needs no
 * cleanup. `GET /api/worker-health` reads it. Platform-wide: no workspace or
 * personal data.
 */
export const workerHeartbeat = pgTable("worker_heartbeat", {
  id: text().primaryKey(),
  /** Database clock, so worker and web clocks never need to agree. */
  beatAt: timestamp({ withTimezone: true }).notNull(),
});

export const auditEventRelations = relations(auditEvent, ({ one }) => ({
  workspace: one(organization, {
    fields: [auditEvent.workspaceId],
    references: [organization.id],
  }),
  actor: one(user, {
    fields: [auditEvent.actorId],
    references: [user.id],
  }),
}));

export const workspaceAbuseConfigRelations = relations(
  workspaceAbuseConfig,
  ({ one }) => ({
    workspace: one(organization, {
      fields: [workspaceAbuseConfig.workspaceId],
      references: [organization.id],
    }),
    updatedByUser: one(user, {
      fields: [workspaceAbuseConfig.updatedBy],
      references: [user.id],
    }),
  }),
);

export const aiCostEventRelations = relations(aiCostEvent, ({ one }) => ({
  workspace: one(organization, {
    fields: [aiCostEvent.workspaceId],
    references: [organization.id],
  }),
  agent: one(agent, {
    fields: [aiCostEvent.agentId],
    references: [agent.id],
  }),
}));

export const insertAuditEventSchema = createInsertSchema(auditEvent);
export const selectAuditEventSchema = createSelectSchema(auditEvent);

export const insertWorkspaceAbuseConfigSchema =
  createInsertSchema(workspaceAbuseConfig);
export const selectWorkspaceAbuseConfigSchema =
  createSelectSchema(workspaceAbuseConfig);

export const insertAiCostEventSchema = createInsertSchema(aiCostEvent);
export const selectAiCostEventSchema = createSelectSchema(aiCostEvent);

export type SelectAuditEvent = z.infer<typeof selectAuditEventSchema>;
export type SelectWorkspaceAbuseConfig = z.infer<
  typeof selectWorkspaceAbuseConfigSchema
>;
export type SelectAiCostEvent = z.infer<typeof selectAiCostEventSchema>;
export type SelectAiMarginAlert = typeof aiMarginAlert.$inferSelect;
export type SelectHealthDigest = typeof healthDigest.$inferSelect;
