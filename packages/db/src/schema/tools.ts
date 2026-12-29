import { relations, sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { generateId } from "@workspace/shared/utils";

import { createInsertSchema, createSelectSchema } from "../lib/zod";
import { agent } from "./agents";
import { organization, user } from "./auth";
import { contact, conversation } from "./conversations";

import type * as z from "zod";

export const toolKindEnum = pgEnum("tool_kind", ["mcp", "http_action"]);

export const toolRiskLevelEnum = pgEnum("tool_risk_level", [
  "read",
  "mutation",
]);

export const toolInvocationStatusEnum = pgEnum("tool_invocation_status", [
  "pending_approval",
  "approved",
  "rejected",
  "executed",
  "failed",
  "blocked",
]);

export interface ToolParameterProperty {
  type: "string" | "number" | "boolean" | "enum";
  required?: boolean;
  description?: string;
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  enumValues?: string[];
}

export interface ToolParameterSchema {
  properties: Record<string, ToolParameterProperty>;
}

export interface McpToolConfig {
  kind: "mcp";
  serverUrl: string;
  toolName: string;
  allowedHosts: string[];
  timeoutMs?: number;
  maxResponseBytes?: number;
  secretId?: string;
  /** The response fields the model may read (issue #630); none: all. */
  responseSchema?: ToolParameterSchema;
}

export interface HttpActionToolConfig {
  kind: "http_action";
  method: "GET" | "POST" | "PUT" | "PATCH";
  urlTemplate: string;
  allowedHosts: string[];
  headers?: Record<string, string>;
  bodyTemplate?: Record<string, unknown>;
  timeoutMs?: number;
  maxResponseBytes?: number;
  secretId?: string;
  /** The response fields the model may read (issue #630); none: all. */
  responseSchema?: ToolParameterSchema;
}

export type AgentToolConfig = McpToolConfig | HttpActionToolConfig;

export const workspaceSecret = pgTable(
  "workspace_secret",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text().notNull(),
    encryptedValue: text().notNull(),
    keyVersion: integer().notNull().default(1),
    /**
     * Host patterns this secret may be sent to (#410). Empty = the secret is
     * never injected into a tool request until an owner binds hosts.
     */
    allowedHosts: text().array().notNull().default([]),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("workspace_secret_workspace_name_idx").on(
      t.workspaceId,
      t.name,
    ),
    index("workspace_secret_workspace_idx").on(t.workspaceId),
    // A Salla store (its merchant marker, `sallaMerchantMarker` in the API)
    // is connected to one workspace at most, so its webhooks reach one.
    uniqueIndex("workspace_secret_salla_merchant_idx")
      .on(t.name)
      .where(sql`${t.name} like 'integration:salla:merchant:%'`),
    // A Zid store (its store marker, `zidStoreMarker` in the API) likewise.
    uniqueIndex("workspace_secret_zid_store_idx")
      .on(t.name)
      .where(sql`${t.name} like 'integration:zid:store:%'`),
  ],
);

export const agentTool = pgTable(
  "agent_tool",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    name: text().notNull(),
    displayName: text().notNull(),
    description: text().notNull(),
    kind: toolKindEnum().notNull(),
    riskLevel: toolRiskLevelEnum().notNull(),
    requiresApproval: boolean().notNull().default(true),
    enabled: boolean().notNull().default(false),
    inputSchema: jsonb().$type<ToolParameterSchema>().notNull(),
    config: jsonb().$type<AgentToolConfig>().notNull(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("agent_tool_agent_name_idx").on(t.agentId, t.name),
    index("agent_tool_workspace_agent_idx").on(t.workspaceId, t.agentId),
  ],
);

export const toolInvocation = pgTable(
  "tool_invocation",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    toolId: text()
      .notNull()
      .references(() => agentTool.id, { onDelete: "cascade" }),
    conversationId: text().references(() => conversation.id, {
      onDelete: "set null",
    }),
    /**
     * The contact this is about, written when its conversation is deleted
     * (retention, agent delete) so a contact erase still finds it (#1027).
     */
    contactId: text().references(() => contact.id, { onDelete: "set null" }),
    status: toolInvocationStatusEnum().notNull(),
    riskLevel: toolRiskLevelEnum().notNull(),
    inputArgs: jsonb().$type<Record<string, unknown>>().notNull(),
    outputResult: jsonb().$type<Record<string, unknown>>(),
    errorMessage: text(),
    requestedBy: text().references(() => user.id, { onDelete: "set null" }),
    approvedBy: text().references(() => user.id, { onDelete: "set null" }),
    decisionReason: text(),
    durationMs: integer(),
    approvedAt: timestamp(),
    executedAt: timestamp(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    index("tool_invocation_workspace_agent_idx").on(
      t.workspaceId,
      t.agentId,
      t.status,
    ),
    index("tool_invocation_tool_idx").on(t.toolId),
    index("tool_invocation_contact_idx").on(t.contactId),
  ],
);

export const workspaceSecretRelations = relations(
  workspaceSecret,
  ({ one }) => ({
    workspace: one(organization, {
      fields: [workspaceSecret.workspaceId],
      references: [organization.id],
    }),
    creator: one(user, {
      fields: [workspaceSecret.createdBy],
      references: [user.id],
    }),
  }),
);

export const agentToolRelations = relations(agentTool, ({ one, many }) => ({
  workspace: one(organization, {
    fields: [agentTool.workspaceId],
    references: [organization.id],
  }),
  agent: one(agent, {
    fields: [agentTool.agentId],
    references: [agent.id],
  }),
  creator: one(user, {
    fields: [agentTool.createdBy],
    references: [user.id],
  }),
  invocations: many(toolInvocation),
}));

export const toolInvocationRelations = relations(toolInvocation, ({ one }) => ({
  workspace: one(organization, {
    fields: [toolInvocation.workspaceId],
    references: [organization.id],
  }),
  agent: one(agent, {
    fields: [toolInvocation.agentId],
    references: [agent.id],
  }),
  tool: one(agentTool, {
    fields: [toolInvocation.toolId],
    references: [agentTool.id],
  }),
  conversation: one(conversation, {
    fields: [toolInvocation.conversationId],
    references: [conversation.id],
  }),
  requester: one(user, {
    fields: [toolInvocation.requestedBy],
    references: [user.id],
  }),
  approver: one(user, {
    fields: [toolInvocation.approvedBy],
    references: [user.id],
  }),
}));

export const insertWorkspaceSecretSchema = createInsertSchema(workspaceSecret);
export const selectWorkspaceSecretSchema = createSelectSchema(workspaceSecret);

export const insertAgentToolSchema = createInsertSchema(agentTool);
export const selectAgentToolSchema = createSelectSchema(agentTool);

export const insertToolInvocationSchema = createInsertSchema(toolInvocation);
export const selectToolInvocationSchema = createSelectSchema(toolInvocation);

export type SelectWorkspaceSecret = z.infer<typeof selectWorkspaceSecretSchema>;
export type SelectAgentTool = z.infer<typeof selectAgentToolSchema>;
export type SelectToolInvocation = z.infer<typeof selectToolInvocationSchema>;
