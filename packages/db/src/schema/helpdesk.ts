import {
  boolean,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { generateId } from "@workspace/shared/utils";

import { organization, user } from "./auth";
import { conversation } from "./conversations";

export const helpdeskProviderEnum = pgEnum("helpdesk_provider", [
  "zendesk",
  "hubspot",
  "freshdesk",
]);

/**
 * A workspace's external helpdesk for AI handoffs (issue #524): at most one
 * per workspace. When it is enabled, a handoff opens a ticket there instead
 * of the deployment's env-configured Chatwoot inbox.
 *
 * `accountId` is the Zendesk subdomain, the Freshdesk domain prefix or the
 * HubSpot Hub ID. It is never a free URL: API hosts are built from it, so a
 * workspace cannot point the server at an arbitrary host. The API token and
 * webhook secret are one AES-GCM envelope from the secrets vault
 * (`encryptWorkspaceSecret`, AAD bound to workspace + connection), never
 * plaintext.
 */
export const helpdeskConnection = pgTable(
  "helpdesk_connection",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    provider: helpdeskProviderEnum().notNull(),
    accountId: text().notNull(),
    credentialsEncrypted: text().notNull(),
    enabled: boolean().notNull().default(true),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [uniqueIndex("helpdesk_connection_workspace_idx").on(t.workspaceId)],
);

/**
 * The helpdesk ticket a conversation was handed off to. Webhooks resolve a
 * ticket only within the connection they were delivered to, so one
 * workspace's helpdesk can never reach another workspace's conversation.
 */
export const helpdeskTicket = pgTable(
  "helpdesk_ticket",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    connectionId: text()
      .notNull()
      .references(() => helpdeskConnection.id, { onDelete: "cascade" }),
    conversationId: text()
      .notNull()
      .references(() => conversation.id, { onDelete: "cascade" }),
    externalTicketId: text().notNull(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("helpdesk_ticket_conversation_idx").on(t.conversationId),
    uniqueIndex("helpdesk_ticket_connection_ticket_idx").on(
      t.connectionId,
      t.externalTicketId,
    ),
    index("helpdesk_ticket_workspace_idx").on(t.workspaceId),
  ],
);

export type SelectHelpdeskConnection = typeof helpdeskConnection.$inferSelect;
export type HelpdeskProvider = (typeof helpdeskProviderEnum.enumValues)[number];
