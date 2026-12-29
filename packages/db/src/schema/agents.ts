import { relations } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { generateId } from "@workspace/shared/utils";

import {
  createInsertSchema,
  createSelectSchema,
  createUpdateSchema,
} from "../lib/zod";
import { organization, team, user } from "./auth";

import type * as z from "zod";

export interface AgentBranding {
  primaryColor?: string;
  avatarUrl?: string;
  position?: "bottom-right" | "bottom-left";
  /** The widget's colours; unset is light. `auto` follows the device. */
  theme?: "light" | "dark" | "auto";
  showPoweredBy?: boolean;
  /** The language the agent answers in, chosen at creation or switched later. */
  language?: "ar" | "en";
}

export interface AgentBusinessHours {
  enabled: boolean;
  timezone: string;
  schedule: Array<{
    dayOfWeek: number; // 0 (Sunday) .. 6 (Saturday)
    startTime: string; // "HH:MM"
    endTime: string; // "HH:MM"
  }>;
  outOfHoursMessage?: string;
}

/**
 * How the agent writes Arabic replies (issue #101): a Saudi dialect, Modern
 * Standard Arabic, or mirroring the customer's own register (the default).
 */
export const AGENT_REPLY_STYLES = ["mirror", "saudi", "msa"] as const;

export type AgentReplyStyle = (typeof AGENT_REPLY_STYLES)[number];

export type PreChatFieldKey = "name" | "email" | "phone";

/**
 * Pre-chat form (issue #56): details asked before the first message. Null
 * or `enabled: false` means no form; only enabled fields are collected.
 */
export interface AgentPreChatForm {
  enabled: boolean;
  fields: Record<PreChatFieldKey, { enabled: boolean; required: boolean }>;
}

/** Value types an owner can give a custom analysis field (issue #477). */
export const ANALYSIS_FIELD_TYPES = ["enum", "text", "number", "date"] as const;

export type AnalysisFieldType = (typeof ANALYSIS_FIELD_TYPES)[number];

/** One value the analysis job extracts per conversation, as the owner named it. */
export interface AgentAnalysisField {
  /** Stable id: the extracted value's key and what rules refer to. */
  key: string;
  name: string;
  type: AnalysisFieldType;
  /** The allowed values of an `enum` field. */
  options?: string[];
}

/**
 * Triage rule (issue #477): when the extracted `field` (sentiment, intent,
 * topic, needs_follow_up or a custom field's key) equals `equals`, set the
 * priority and add the labels.
 */
export interface AgentAnalysisRule {
  field: string;
  equals: string;
  priority?: "urgent" | "high" | "normal" | "low";
  labelIds?: string[];
}

/**
 * Conversation analysis settings (issue #477). Null means no custom fields,
 * no rules and no sentiment handoff.
 */
export interface AgentAnalysisSettings {
  fields: AgentAnalysisField[];
  rules: AgentAnalysisRule[];
  /** Hand a conversation to a human once it turns negative (off by default). */
  negativeSentimentHandoff: boolean;
}

/**
 * Widget access by visitor country (issue #515): `allow` serves only the
 * listed countries, `block` refuses them, `off` keeps the list unused. Codes
 * are ISO 3166-1 alpha-2, upper case. Null means off.
 */
export const AGENT_COUNTRY_ACCESS_MODES = ["off", "allow", "block"] as const;

export type AgentCountryAccessMode =
  (typeof AGENT_COUNTRY_ACCESS_MODES)[number];

export interface AgentCountryAccess {
  mode: AgentCountryAccessMode;
  countries: string[];
}

/**
 * One step of a procedure (issue #476): what the agent does, in order. A
 * step may name one of the agent's tools (`agent_tool.id`); the call still
 * goes through the tool's approval gate.
 */
export interface AgentProcedureStep {
  instruction: string;
  toolId?: string | null;
}

/**
 * A procedure (issue #476): a step-by-step playbook the agent follows when a
 * conversation matches its trigger. Stored on the agent version, so it is
 * published and restored with the rest of the configuration. `id` stays the
 * same across versions (conversations remember it).
 */
export interface AgentProcedure {
  id: string;
  name: string;
  trigger: string;
  steps: AgentProcedureStep[];
}

/** A quick reply of a flow `buttons` node (issue #494). */
export interface AgentFlowButton {
  /** Stable within the node: the edge for this choice starts here. */
  id: string;
  label: string;
}

export interface AgentFlowPosition {
  x: number;
  y: number;
}

/** How a flow `question` node checks the answer before saving it. */
export type AgentFlowAnswerKind = "text" | "email" | "phone" | "number";

export type AgentFlowConditionOperator =
  | "equals"
  | "not_equals"
  | "contains"
  | "is_set"
  | "is_not_set"
  | "greater_than"
  | "less_than";

interface AgentFlowNodeBase {
  id: string;
  /** Canvas position in reading order: x grows away from the start side. */
  position: AgentFlowPosition;
}

/**
 * One node of a flow (issue #494). Edges leave a node through a handle:
 * `next` for single-exit nodes, a button id for `buttons`, `true`/`false`
 * for `condition` and `success`/`failure` for `http`.
 */
export type AgentFlowNode =
  | (AgentFlowNodeBase & { type: "start"; data: Record<string, never> })
  | (AgentFlowNodeBase & { type: "message"; data: { text: string } })
  | (AgentFlowNodeBase & {
      type: "buttons";
      data: { text: string; buttons: AgentFlowButton[] };
    })
  | (AgentFlowNodeBase & {
      type: "question";
      data: {
        text: string;
        /** The variable the answer is saved to. */
        variable: string;
        validation: AgentFlowAnswerKind;
        /** Asked again after an invalid answer (a default text otherwise). */
        retryText?: string;
      };
    })
  | (AgentFlowNodeBase & {
      type: "condition";
      data: {
        variable: string;
        operator: AgentFlowConditionOperator;
        value?: string;
      };
    })
  | (AgentFlowNodeBase & {
      type: "http";
      data: {
        /** One of the agent's HTTP actions (`agent_tool.id`). */
        toolId: string | null;
        /** Prefix for the response's top-level fields saved as variables. */
        saveAs?: string;
      };
    })
  | (AgentFlowNodeBase & { type: "handoff"; data: { text?: string } })
  | (AgentFlowNodeBase & { type: "ai"; data: Record<string, never> })
  | (AgentFlowNodeBase & { type: "end"; data: { text?: string } });

export type AgentFlowNodeType = AgentFlowNode["type"];

export interface AgentFlowEdge {
  id: string;
  source: string;
  /** The handle the edge leaves `source` through (see `AgentFlowNode`). */
  sourceHandle: string;
  target: string;
}

/** What starts a flow while no flow waits for an answer. */
export type AgentFlowTrigger =
  | { type: "conversation_start" }
  | { type: "keyword"; keywords: string[] }
  /** A starter button on the widget and hosted page with this label. */
  | { type: "button"; label: string };

/**
 * A guided conversation built on the canvas (issue #494). Stored on the
 * agent version like procedures, so it is drafted, published and restored
 * with the rest of the configuration. `id` stays the same across versions
 * (conversations remember it).
 */
export interface AgentFlow {
  id: string;
  name: string;
  enabled: boolean;
  trigger: AgentFlowTrigger;
  nodes: AgentFlowNode[];
  edges: AgentFlowEdge[];
}

export const agentStatusEnum = pgEnum("agent_status", [
  "draft",
  "active",
  "paused",
  "archived",
]);

export const modelProviderEnum = pgEnum("model_provider", [
  "openai",
  "anthropic",
  "google",
]);

export const agent = pgTable(
  "agent",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text().notNull(),
    slug: text().notNull(),
    description: text(),
    status: agentStatusEnum().notNull().default("draft"),
    currentReleaseId: text(),
    branding: jsonb().$type<AgentBranding>(),
    suggestedPrompts: jsonb().$type<string[]>(),
    businessHours: jsonb().$type<AgentBusinessHours>(),
    promptVariables: jsonb().$type<Record<string, string>>(),
    preChatForm: jsonb().$type<AgentPreChatForm>(),
    countryAccess: jsonb().$type<AgentCountryAccess>(),
    visionEnabled: boolean().notNull().default(false),
    /**
     * Owner setting (issue #511): publishing needs a passing simulated-
     * customer run on the version being published.
     */
    blockPublishOnFailedEval: boolean().notNull().default(false),
    /**
     * Web search tool (issue #509): used only when the server has a search
     * backend and the knowledge base has no answer.
     */
    webSearchEnabled: boolean().notNull().default(false),
    /** ASCII hosts web search may use (subdomains included); empty: any. */
    webSearchDomains: text().array().notNull().default([]),
    analysisSettings: jsonb().$type<AgentAnalysisSettings>(),
    /** Up to 3 suggested follow-up replies after each AI answer (#101). */
    followUpSuggestions: boolean().notNull().default(false),
    /** One clarifying question for an unclear message (issue #622). */
    clarifyingQuestions: boolean().notNull().default(true),
    // Team an AI handoff is routed to (issue #478). Same-workspace is also
    // enforced by the hand-written composite FK agent_default_team_workspace_fk.
    defaultTeamId: text().references(() => team.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("agent_workspace_slug_idx").on(t.workspaceId, t.slug),
    index("agent_workspace_status_idx").on(t.workspaceId, t.status),
    index("agent_default_team_idx").on(t.defaultTeamId),
  ],
);

export const agentVersion = pgTable(
  "agent_version",
  {
    id: text().primaryKey().$defaultFn(generateId),
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    versionNumber: integer().notNull(),
    systemPrompt: text().notNull(),
    modelProvider: modelProviderEnum().notNull().default("openai"),
    modelName: text().notNull().default("gpt-4o-mini"),
    temperature: real().notNull().default(0.2),
    maxTokens: integer().notNull().default(1000),
    refusalPhrase: text().notNull(),
    replyStyle: text().$type<AgentReplyStyle>().notNull().default("mirror"),
    /** Procedures the agent follows (issue #476), in display order. */
    procedures: jsonb().$type<AgentProcedure[]>().notNull().default([]),
    /** Guided conversations built on the canvas (issue #494). */
    flows: jsonb().$type<AgentFlow[]>().notNull().default([]),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("agent_version_number_idx").on(t.agentId, t.versionNumber),
  ],
);

export const agentRelease = pgTable(
  "agent_release",
  {
    id: text().primaryKey().$defaultFn(generateId),
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    versionId: text()
      .notNull()
      .references(() => agentVersion.id, { onDelete: "cascade" }),
    publishedBy: text().references(() => user.id, { onDelete: "set null" }),
    changelog: text(),
    publishedAt: timestamp().notNull().defaultNow(),
  },
  (t) => [index("agent_release_agent_idx").on(t.agentId)],
);

export const allowedDomain = pgTable(
  "allowed_domain",
  {
    id: text().primaryKey().$defaultFn(generateId),
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    domain: text().notNull(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("allowed_domain_agent_domain_idx").on(t.agentId, t.domain),
  ],
);

/**
 * Where the widget was last loaded from (issue #171): one row per agent,
 * upserted by the public widget config call once the origin passes the
 * allowed-domains check. Powers the Deploy tab's "Live on <domain>".
 */
export const agentWidgetEmbed = pgTable("agent_widget_embed", {
  agentId: text()
    .primaryKey()
    .references(() => agent.id, { onDelete: "cascade" }),
  origin: text().notNull(),
  lastSeenAt: timestamp().notNull().defaultNow(),
});

export const agentRelations = relations(agent, ({ many, one }) => ({
  workspace: one(organization, {
    fields: [agent.workspaceId],
    references: [organization.id],
  }),
  versions: many(agentVersion),
  releases: many(agentRelease),
  allowedDomains: many(allowedDomain),
}));

export const agentVersionRelations = relations(
  agentVersion,
  ({ many, one }) => ({
    agent: one(agent, {
      fields: [agentVersion.agentId],
      references: [agent.id],
    }),
    author: one(user, {
      fields: [agentVersion.createdBy],
      references: [user.id],
    }),
    releases: many(agentRelease),
  }),
);

export const agentReleaseRelations = relations(agentRelease, ({ one }) => ({
  agent: one(agent, {
    fields: [agentRelease.agentId],
    references: [agent.id],
  }),
  version: one(agentVersion, {
    fields: [agentRelease.versionId],
    references: [agentVersion.id],
  }),
  publisher: one(user, {
    fields: [agentRelease.publishedBy],
    references: [user.id],
  }),
}));

export const allowedDomainRelations = relations(allowedDomain, ({ one }) => ({
  agent: one(agent, {
    fields: [allowedDomain.agentId],
    references: [agent.id],
  }),
}));

export const insertAgentSchema = createInsertSchema(agent);
export const selectAgentSchema = createSelectSchema(agent);
export const updateAgentSchema = createUpdateSchema(agent);

export const insertAgentVersionSchema = createInsertSchema(agentVersion);
export const selectAgentVersionSchema = createSelectSchema(agentVersion);
export const updateAgentVersionSchema = createUpdateSchema(agentVersion);

export const insertAgentReleaseSchema = createInsertSchema(agentRelease);
export const selectAgentReleaseSchema = createSelectSchema(agentRelease);
export const updateAgentReleaseSchema = createUpdateSchema(agentRelease);

export const insertAllowedDomainSchema = createInsertSchema(allowedDomain);
export const selectAllowedDomainSchema = createSelectSchema(allowedDomain);
export const updateAllowedDomainSchema = createUpdateSchema(allowedDomain);

export type SelectAgent = z.infer<typeof selectAgentSchema>;
export type InsertAgent = z.infer<typeof insertAgentSchema>;
export type UpdateAgent = z.infer<typeof updateAgentSchema>;

export type SelectAgentVersion = z.infer<typeof selectAgentVersionSchema>;
export type InsertAgentVersion = z.infer<typeof insertAgentVersionSchema>;
export type UpdateAgentVersion = z.infer<typeof updateAgentVersionSchema>;

export type SelectAgentRelease = z.infer<typeof selectAgentReleaseSchema>;
export type InsertAgentRelease = z.infer<typeof insertAgentReleaseSchema>;
export type UpdateAgentRelease = z.infer<typeof updateAgentReleaseSchema>;

export type SelectAllowedDomain = z.infer<typeof selectAllowedDomainSchema>;
export type InsertAllowedDomain = z.infer<typeof insertAllowedDomainSchema>;
export type UpdateAllowedDomain = z.infer<typeof updateAllowedDomainSchema>;

export type IAgent = SelectAgent;
export type IAgentVersion = SelectAgentVersion;
export type IAgentRelease = SelectAgentRelease;
export type IAllowedDomain = SelectAllowedDomain;
