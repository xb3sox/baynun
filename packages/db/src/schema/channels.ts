import { relations, sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { generateId } from "@workspace/shared/utils";

import { createSelectSchema } from "../lib/zod";
import { agent } from "./agents";
import { organization, user } from "./auth";
import { contact, message } from "./conversations";

import type * as z from "zod";

export const channelTypeEnum = pgEnum("channel_type", ["whatsapp"]);

// `pending` = created, not yet verified by the provider; `connected` = live;
// `disabled` = refuses all inbound traffic (the row keeps its phone number).
export const channelConnectionStatusEnum = pgEnum("channel_connection_status", [
  "pending",
  "connected",
  "disabled",
]);

/**
 * A workspace's connection to an external messaging channel (WhatsApp Cloud
 * API). Provider credentials are AES-GCM envelopes from the secrets vault
 * (`encryptWorkspaceSecret`, AAD bound to workspace + connection) — never
 * plaintext. The verify token is stored only as its SHA-256.
 */
export const channelConnection = pgTable(
  "channel_connection",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    type: channelTypeEnum().notNull().default("whatsapp"),
    status: channelConnectionStatusEnum().notNull().default("pending"),
    // Agent that answers inbound messages on this connection.
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    // Meta phone number id: the tenant routing key of every inbound payload.
    phoneNumberId: text().notNull(),
    wabaId: text(),
    displayPhoneNumber: text(),
    verifyTokenHash: text(),
    accessTokenEncrypted: text(),
    appSecretEncrypted: text(),
    // Test number / simulator use: never a production customer line.
    sandbox: boolean().notNull().default(false),
    // Meta's messaging limit (issue #531): unique customers the business may
    // message first (templates) per rolling 24h: 250, 2000, 10000, 100000;
    // null = unlimited. Campaigns never queue past it. Meta's lowest tier
    // by default, raised by the owner to match their account.
    messagingLimit: integer().default(250),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    // One phone number maps to exactly one workspace, platform-wide.
    uniqueIndex("channel_connection_phone_number_id_idx").on(t.phoneNumberId),
    index("channel_connection_workspace_idx").on(t.workspaceId),
    // Each verify token identifies exactly one connection in the handshake.
    uniqueIndex("channel_connection_verify_token_hash_idx").on(
      t.verifyTokenHash,
    ),
    // Target of tenant-qualified foreign keys (missions, #533).
    unique("channel_connection_id_workspace_unique").on(t.id, t.workspaceId),
  ],
);

export const channelConnectionRelations = relations(
  channelConnection,
  ({ one }) => ({
    workspace: one(organization, {
      fields: [channelConnection.workspaceId],
      references: [organization.id],
    }),
    agent: one(agent, {
      fields: [channelConnection.agentId],
      references: [agent.id],
    }),
    creator: one(user, {
      fields: [channelConnection.createdBy],
      references: [user.id],
    }),
  }),
);

// `queued` = waiting for a worker (or its backoff); `sending` = claimed and
// handed to the provider (the idempotency marker: never re-sent
// automatically); `done` = settled; `failed` = permanent failure.
export const whatsappSendJobStatusEnum = pgEnum("whatsapp_send_job_status", [
  "queued",
  "sending",
  "done",
  "failed",
]);

/**
 * Durable outbox for WhatsApp sends (issue #66): one row per outbound
 * message, written in the same transaction as the `pending` message and
 * drained by the worker.
 */
export const whatsappSendJob = pgTable(
  "whatsapp_send_job",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    messageId: text()
      .notNull()
      .references(() => message.id, { onDelete: "cascade" }),
    status: whatsappSendJobStatusEnum().notNull().default("queued"),
    // Sent to Meta as `biz_opaque_callback_data`; renewed on every re-queue,
    // so a late status of an earlier attempt never settles a retry.
    callbackId: text().notNull().$defaultFn(generateId),
    // Campaign sends (issue #531): claimed only when no other job is due, so
    // replies to customers never wait behind a campaign.
    bulk: boolean().notNull().default(false),
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp().notNull().defaultNow(),
    lastError: text(),
    startedAt: timestamp(),
    completedAt: timestamp(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("whatsapp_send_job_message_idx").on(t.messageId),
    uniqueIndex("whatsapp_send_job_callback_idx").on(t.callbackId),
    index("whatsapp_send_job_status_next_idx").on(
      t.status,
      t.bulk,
      t.nextAttemptAt,
    ),
    index("whatsapp_send_job_workspace_idx").on(t.workspaceId),
  ],
);

export const whatsappTemplateCategoryEnum = pgEnum(
  "whatsapp_template_category",
  ["marketing", "utility", "authentication"],
);

// Mirrors Meta's review state; only `approved` templates can be sent.
export const whatsappTemplateStatusEnum = pgEnum("whatsapp_template_status", [
  "approved",
  "pending",
  "rejected",
  "paused",
  "disabled",
]);

// Appointment notices a template can carry outside the 24h window (#212).
export const whatsappTemplateAppointmentNoticeEnum = pgEnum(
  "whatsapp_template_appointment_notice",
  ["confirm", "reschedule", "cancel"],
);

/**
 * A message template the workspace has had approved in Meta for one
 * connection (issue #66, slice 2). Entered by hand for now; the body keeps
 * Meta's positional variables (`{{1}}`, `{{2}}`, ...). `appointmentNotice`
 * maps it to a staff appointment action: at most one per connection, action
 * and language.
 */
export const whatsappTemplate = pgTable(
  "whatsapp_template",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    connectionId: text()
      .notNull()
      .references(() => channelConnection.id, { onDelete: "cascade" }),
    name: text().notNull(),
    languageCode: text().notNull(),
    category: whatsappTemplateCategoryEnum().notNull(),
    bodyText: text().notNull(),
    variableCount: integer().notNull().default(0),
    status: whatsappTemplateStatusEnum().notNull().default("approved"),
    appointmentNotice: whatsappTemplateAppointmentNoticeEnum(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    // Meta identifies a template by name + language within its account.
    uniqueIndex("whatsapp_template_connection_name_lang_idx").on(
      t.connectionId,
      t.name,
      t.languageCode,
    ),
    index("whatsapp_template_workspace_idx").on(t.workspaceId),
    uniqueIndex("whatsapp_template_appointment_notice_idx")
      .on(t.connectionId, t.appointmentNotice, t.languageCode)
      .where(sql`${t.appointmentNotice} is not null`),
    // Target of tenant-qualified foreign keys (missions, #533).
    unique("whatsapp_template_id_workspace_unique").on(t.id, t.workspaceId),
  ],
);

/**
 * A contact's consent to business-initiated (template) messages on one
 * connection, from their latest opt-out / opt-in keyword. `eventAt` is
 * Meta's timestamp of that message: an older keyword delivered late never
 * overrides a newer one. Both transitions are audited.
 */
export const whatsappOptOut = pgTable(
  "whatsapp_opt_out",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    connectionId: text()
      .notNull()
      .references(() => channelConnection.id, { onDelete: "cascade" }),
    contactId: text()
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    optedOut: boolean().notNull().default(true),
    eventAt: timestamp().notNull(),
    keyword: text(),
    sourceMessageId: text(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("whatsapp_opt_out_connection_contact_idx").on(
      t.connectionId,
      t.contactId,
    ),
    index("whatsapp_opt_out_workspace_idx").on(t.workspaceId),
  ],
);

// Store and booking events that can send a template on their own (#532).
export const whatsappEventEnum = pgEnum("whatsapp_event", [
  "order_created",
  "order_fulfilled",
  "appointment_booked",
  "cart_abandoned",
]);

/**
 * The owner's mapping of an event to a template on one connection (#532):
 * `variables[i]` names the event value that fills `{{i + 1}}`. At most one
 * per connection and event; `enabled` is the owner's on/off switch.
 */
export const whatsappEventTemplate = pgTable(
  "whatsapp_event_template",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    connectionId: text()
      .notNull()
      .references(() => channelConnection.id, { onDelete: "cascade" }),
    event: whatsappEventEnum().notNull(),
    templateId: text()
      .notNull()
      .references(() => whatsappTemplate.id, { onDelete: "cascade" }),
    variables: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    enabled: boolean().notNull().default(true),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("whatsapp_event_template_connection_event_idx").on(
      t.connectionId,
      t.event,
    ),
    index("whatsapp_event_template_workspace_event_idx").on(
      t.workspaceId,
      t.event,
    ),
    index("whatsapp_event_template_template_idx").on(t.templateId),
  ],
);

export const whatsappEventSendStatusEnum = pgEnum(
  "whatsapp_event_send_status",
  ["queued", "skipped"],
);

/**
 * Send log of event templates (#532): one row per event a workspace's
 * automation handled, sent (`queued` in the outbox; the message carries the
 * delivery state) or `skipped` with the reason. The unique key is the
 * idempotency guard: a repeated event (a webhook retry) sends nothing.
 * Rows go with their contact, so a contact erase leaves none behind.
 */
export const whatsappEventSend = pgTable(
  "whatsapp_event_send",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    event: whatsappEventEnum().notNull(),
    // Source-scoped id of the event, e.g. `shopify:<shop>:orders/create:<id>`.
    eventKey: text().notNull(),
    status: whatsappEventSendStatusEnum().notNull(),
    reason: text(),
    connectionId: text().references(() => channelConnection.id, {
      onDelete: "set null",
    }),
    contactId: text().references(() => contact.id, { onDelete: "cascade" }),
    messageId: text().references(() => message.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("whatsapp_event_send_workspace_key_idx").on(
      t.workspaceId,
      t.eventKey,
    ),
    index("whatsapp_event_send_workspace_created_idx").on(
      t.workspaceId,
      t.createdAt,
    ),
    index("whatsapp_event_send_connection_idx").on(t.connectionId),
    index("whatsapp_event_send_contact_idx").on(t.contactId),
    index("whatsapp_event_send_message_idx").on(t.messageId),
    // A Shopify retry after the shop moved to another workspace (#577).
    index("whatsapp_event_send_event_key_idx").on(t.eventKey),
  ],
);

/** The owner's abandoned-cart reminder delay (#535); no row: the default. */
export const abandonedCartSetting = pgTable(
  "abandoned_cart_setting",
  {
    workspaceId: text()
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    delayMinutes: integer().notNull(),
    updatedBy: text().references(() => user.id, { onDelete: "set null" }),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check(
      "abandoned_cart_setting_delay_check",
      sql`${t.delayMinutes} between 15 and 10080`,
    ),
  ],
);

export const abandonedCartStatusEnum = pgEnum("abandoned_cart_status", [
  "pending",
  "reminded",
  "skipped",
  "ordered",
  "recovered",
]);

export const abandonedCartPlatformEnum = pgEnum("abandoned_cart_platform", [
  "shopify",
  "salla",
]);

/**
 * One abandoned checkout of a connected store (#535), at most one reminder
 * sequence each: the unique key is the store's cart id. A `pending` cart
 * keeps how to reach the buyer until the owner's delay passes; once
 * resolved the phone, name and link are cleared, and only the store, cart,
 * totals and outcome are kept (for recovered orders and revenue).
 */
export const abandonedCart = pgTable(
  "abandoned_cart",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    platform: abandonedCartPlatformEnum().notNull(),
    // `<shop>.myshopify.com`, or the Salla merchant id.
    store: text().notNull(),
    cartId: text().notNull(),
    status: abandonedCartStatusEnum().notNull().default("pending"),
    reason: text(),
    phone: text(),
    customerName: text(),
    cartUrl: text(),
    language: text(),
    total: numeric({ precision: 14, scale: 2, mode: "number" }),
    currency: text(),
    // The buyer's last activity on the cart: the delay counts from it.
    abandonedAt: timestamp({ withTimezone: true }).notNull(),
    remindedAt: timestamp({ withTimezone: true }),
    orderId: text(),
    orderTotal: numeric({ precision: 14, scale: 2, mode: "number" }),
    orderCurrency: text(),
    orderedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("abandoned_cart_workspace_cart_idx").on(
      t.workspaceId,
      t.platform,
      t.store,
      t.cartId,
    ),
    index("abandoned_cart_pending_idx")
      .on(t.abandonedAt)
      .where(sql`${t.status} = 'pending'`),
  ],
);

// `draft` = AI replies wait for staff approval; `auto` = sent right away.
export const emailReplyModeEnum = pgEnum("email_reply_mode", ["draft", "auto"]);

/**
 * A workspace's support inbox on the email channel (issue #108). The inbound
 * parse provider posts each email to `/api/channels/email/inbound/:token`;
 * the token identifies the inbox and is stored only as its SHA-256. Replies
 * go out with `address` as Reply-To, so the customer's answer comes back to
 * the same inbox and threads by its In-Reply-To / References headers.
 */
export const emailChannel = pgTable(
  "email_channel",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    // Support address customers write to (lowercase).
    address: text().notNull(),
    inboundTokenHash: text().notNull(),
    replyMode: emailReplyModeEnum().notNull().default("draft"),
    status: channelConnectionStatusEnum().notNull().default("connected"),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    // One inbox per address within a workspace. Not platform-wide: nothing
    // proves a workspace owns the address, so a global index would let any
    // workspace squat another's support address. Inbound routes by token.
    uniqueIndex("email_channel_workspace_address_idx").on(
      t.workspaceId,
      t.address,
    ),
    uniqueIndex("email_channel_inbound_token_hash_idx").on(t.inboundTokenHash),
    index("email_channel_workspace_idx").on(t.workspaceId),
  ],
);

export const emailChannelRelations = relations(emailChannel, ({ one }) => ({
  workspace: one(organization, {
    fields: [emailChannel.workspaceId],
    references: [organization.id],
  }),
  agent: one(agent, {
    fields: [emailChannel.agentId],
    references: [agent.id],
  }),
}));

export const emailMailboxProviderEnum = pgEnum("email_mailbox_provider", [
  "gmail",
  "outlook",
]);

/**
 * A Gmail or Outlook mailbox connected with OAuth (issue #523), feeding its
 * `email_channel` inbox instead of a forwarding address. The access and
 * refresh tokens are one secrets-vault envelope (AAD bound to workspace +
 * mailbox), never plaintext. A mailbox belongs to exactly one workspace,
 * keyed by an account id its owner cannot change; pushes route by account
 * address (Gmail) or subscription id (Graph). Graph's clientState is stored only as SHA-256.
 */
export const emailMailbox = pgTable(
  "email_mailbox",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    emailChannelId: text()
      .notNull()
      .references(() => emailChannel.id, { onDelete: "cascade" }),
    provider: emailMailboxProviderEnum().notNull(),
    // Connected account's address (lowercase): display, Gmail push routing.
    accountEmail: text().notNull(),
    // Owner-immutable account id that keys the mailbox: the address for
    // Gmail, the Graph user id for Outlook (mail / UPN are admin-settable).
    accountId: text().notNull(),
    tokensEncrypted: text().notNull(),
    accessTokenExpiresAt: timestamp().notNull(),
    scope: text().notNull(),
    // Push: Gmail watch / Graph subscription, renewed before it expires.
    pushSubscriptionId: text(),
    pushClientStateHash: text(),
    pushExpiresAt: timestamp(),
    // Gmail historyId / Graph delta link: where the next sync resumes.
    syncCursor: text(),
    status: channelConnectionStatusEnum().notNull().default("connected"),
    // Why a `disabled` mailbox stopped syncing (`token_revoked`); null else.
    disabledReason: text(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("email_mailbox_email_channel_idx").on(t.emailChannelId),
    uniqueIndex("email_mailbox_provider_account_idx").on(
      t.provider,
      t.accountId,
    ),
    uniqueIndex("email_mailbox_push_subscription_idx").on(t.pushSubscriptionId),
    index("email_mailbox_workspace_idx").on(t.workspaceId),
  ],
);

export const emailMailboxRelations = relations(emailMailbox, ({ one }) => ({
  workspace: one(organization, {
    fields: [emailMailbox.workspaceId],
    references: [organization.id],
  }),
  inbox: one(emailChannel, {
    fields: [emailMailbox.emailChannelId],
    references: [emailChannel.id],
  }),
}));

/**
 * A workspace's Chatwoot Agent Bot (issue #525): the agent answers in every
 * Chatwoot inbox the bot is connected to (Line, TikTok, SMS, ...). Chatwoot
 * posts bot events to `/api/channels/chatwoot/bot/:token`; the token
 * identifies the connection and is stored only as its SHA-256. The bot's
 * access token (API calls back into Chatwoot) and its webhook signing secret
 * are AES-GCM envelopes from the secrets vault, AAD bound to workspace +
 * connection, like `channel_connection`.
 */
export const chatwootBotConnection = pgTable(
  "chatwoot_bot_connection",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    status: channelConnectionStatusEnum().notNull().default("connected"),
    // Chatwoot installation origin (https), e.g. https://app.chatwoot.com.
    baseUrl: text().notNull(),
    chatwootAccountId: text().notNull(),
    inboundTokenHash: text().notNull(),
    accessTokenEncrypted: text().notNull(),
    // Chatwoot 4.13+ signs bot webhooks; older versions rely on the token.
    webhookSecretEncrypted: text(),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("chatwoot_bot_connection_inbound_token_hash_idx").on(
      t.inboundTokenHash,
    ),
    // One bot per Chatwoot account within a workspace.
    uniqueIndex("chatwoot_bot_connection_workspace_account_idx").on(
      t.workspaceId,
      t.baseUrl,
      t.chatwootAccountId,
    ),
    index("chatwoot_bot_connection_workspace_idx").on(t.workspaceId),
  ],
);

export const chatwootBotConnectionRelations = relations(
  chatwootBotConnection,
  ({ one }) => ({
    workspace: one(organization, {
      fields: [chatwootBotConnection.workspaceId],
      references: [organization.id],
    }),
    agent: one(agent, {
      fields: [chatwootBotConnection.agentId],
      references: [agent.id],
    }),
  }),
);

/**
 * A workspace's Telegram bot (issue #522). The owner pastes the BotFather
 * token; it is stored only as a secrets-vault envelope
 * (`encryptWorkspaceSecret`, AAD bound to workspace + channel). Telegram
 * posts updates to `/api/channels/telegram/webhook/:id` with the secret
 * token given at `setWebhook`, stored only as its SHA-256. Disconnecting
 * deletes the webhook at Telegram and this row (token and secret with it).
 */
export const telegramChannel = pgTable(
  "telegram_channel",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // Agent that answers inbound messages on this bot.
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    // Telegram's numeric id of the bot (from `getMe`).
    botId: text().notNull(),
    botUsername: text(),
    botTokenEncrypted: text().notNull(),
    webhookSecretHash: text().notNull(),
    status: channelConnectionStatusEnum().notNull().default("pending"),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    // A bot has one webhook, so it belongs to exactly one workspace.
    uniqueIndex("telegram_channel_bot_id_idx").on(t.botId),
    index("telegram_channel_workspace_idx").on(t.workspaceId),
    // Target of tenant-qualified foreign keys (missions, #648).
    unique("telegram_channel_id_workspace_unique").on(t.id, t.workspaceId),
  ],
);

export const telegramChannelRelations = relations(
  telegramChannel,
  ({ one }) => ({
    workspace: one(organization, {
      fields: [telegramChannel.workspaceId],
      references: [organization.id],
    }),
    agent: one(agent, {
      fields: [telegramChannel.agentId],
      references: [agent.id],
    }),
  }),
);

/**
 * A workspace's Facebook Page, and the Instagram professional account linked
 * to it, for Messenger and Instagram DMs (issue #107). The owner connects it
 * through Meta's OAuth dialog; the Page access token is stored only as a
 * secrets-vault envelope (`encryptWorkspaceSecret`, AAD bound to workspace +
 * channel). Inbound DMs arrive at the app-wide webhook signed with the Meta
 * app secret and are routed by `pageId` (Messenger) or `instagramAccountId`
 * (Instagram), each unique platform-wide. `sandbox` rows belong to the
 * simulator (local and e2e): they never call Meta and are refused in
 * production.
 */
export const metaChannel = pgTable(
  "meta_channel",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    // Agent that answers inbound DMs on this Page and its Instagram account.
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    pageId: text().notNull(),
    pageName: text(),
    instagramAccountId: text(),
    instagramUsername: text(),
    pageTokenEncrypted: text().notNull(),
    status: channelConnectionStatusEnum().notNull().default("pending"),
    // Why a `disabled` Page stopped answering (`token_revoked`); null else.
    disabledReason: text(),
    sandbox: boolean().notNull().default(false),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    // A Page (and its Instagram account) belongs to exactly one workspace.
    uniqueIndex("meta_channel_page_id_idx").on(t.pageId),
    uniqueIndex("meta_channel_instagram_account_id_idx").on(
      t.instagramAccountId,
    ),
    index("meta_channel_workspace_idx").on(t.workspaceId),
    // Target of tenant-qualified foreign keys (missions, #648).
    unique("meta_channel_id_workspace_unique").on(t.id, t.workspaceId),
  ],
);

// The chats a channel opt-out applies to: a Telegram bot's, or a Page's
// Messenger or Instagram DMs (issue #648).
export const channelOptOutChannelEnum = pgEnum("channel_opt_out_channel", [
  "telegram",
  "messenger",
  "instagram",
]);

/**
 * A contact's consent to business-initiated messages (missions, #648) on a
 * Telegram bot or a Page's Messenger or Instagram DMs, from their latest
 * STOP / START keyword or a mission reply judged a request to stop all
 * messages; WhatsApp's is `whatsapp_opt_out`. `eventAt` is the platform's
 * timestamp of that message: an older one delivered late never overrides a
 * newer one. The contact is the channel's own user (a Telegram user, a PSID
 * or an IGSID); every reference is tenant-qualified and cascades.
 */
export const channelOptOut = pgTable(
  "channel_opt_out",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    channel: channelOptOutChannelEnum().notNull(),
    /** The bot (`telegram`). */
    telegramChannelId: text(),
    /** The Page (`messenger`, `instagram`). */
    metaChannelId: text(),
    contactId: text().notNull(),
    optedOut: boolean().notNull().default(true),
    eventAt: timestamp().notNull(),
    keyword: text(),
    sourceMessageId: text(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    foreignKey({
      name: "channel_opt_out_telegram_channel_workspace_fk",
      columns: [t.telegramChannelId, t.workspaceId],
      foreignColumns: [telegramChannel.id, telegramChannel.workspaceId],
    }).onDelete("cascade"),
    foreignKey({
      name: "channel_opt_out_meta_channel_workspace_fk",
      columns: [t.metaChannelId, t.workspaceId],
      foreignColumns: [metaChannel.id, metaChannel.workspaceId],
    }).onDelete("cascade"),
    foreignKey({
      name: "channel_opt_out_contact_workspace_fk",
      columns: [t.contactId, t.workspaceId],
      foreignColumns: [contact.id, contact.workspaceId],
    }).onDelete("cascade"),
    // One consent per contact per bot or Page (and platform).
    uniqueIndex("channel_opt_out_target_contact_idx").on(
      t.channel,
      sql`coalesce(${t.telegramChannelId}, ${t.metaChannelId})`,
      t.contactId,
    ),
    index("channel_opt_out_workspace_idx").on(t.workspaceId),
    index("channel_opt_out_telegram_channel_idx").on(t.telegramChannelId),
    index("channel_opt_out_meta_channel_idx").on(t.metaChannelId),
    index("channel_opt_out_contact_idx").on(t.contactId),
    check(
      "channel_opt_out_target_check",
      sql`(${t.channel} = 'telegram' and ${t.telegramChannelId} is not null and ${t.metaChannelId} is null)
        or (${t.channel} in ('messenger', 'instagram') and ${t.metaChannelId} is not null and ${t.telegramChannelId} is null)`,
    ),
  ],
);

/**
 * Pages a finished Meta sign-in returned, waiting for the admin to tick the
 * ones to connect (issue #107). Short-lived, bound to the workspace and the
 * user who signed in, deleted on use. The Pages, with their tokens, are one
 * secrets-vault envelope: no plaintext token is stored.
 */
export const metaOAuthSelection = pgTable(
  "meta_oauth_selection",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    agentId: text()
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    pagesEncrypted: text().notNull(),
    expiresAt: timestamp().notNull(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    index("meta_oauth_selection_workspace_idx").on(t.workspaceId),
    index("meta_oauth_selection_expires_idx").on(t.expiresAt),
  ],
);

export const metaChannelRelations = relations(metaChannel, ({ one }) => ({
  workspace: one(organization, {
    fields: [metaChannel.workspaceId],
    references: [organization.id],
  }),
  agent: one(agent, {
    fields: [metaChannel.agentId],
    references: [agent.id],
  }),
}));

export const selectChannelConnectionSchema =
  createSelectSchema(channelConnection);

export type SelectChannelConnection = z.infer<
  typeof selectChannelConnectionSchema
>;
