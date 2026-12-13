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
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { generateId } from "@workspace/shared/utils";

import { organization, user } from "./auth";
import { channelConnection, whatsappTemplate } from "./channels";
import { contactSegment } from "./contacts";
import { contact, message } from "./conversations";

/**
 * WhatsApp template campaigns (issue #531): one approved template sent to a
 * contact segment at a chosen time. The worker resolves the segment when the
 * campaign starts (one recipient row per contact with a phone), then queues
 * the recipients through the WhatsApp outbox a few at a time. Delivery and
 * read counts come from the queued messages' statuses; replies are stamped
 * on the recipient when the customer's next message arrives.
 */

// `scheduled` = waiting for its send time; `running` = recipients are being
// queued; `completed` = every recipient was queued or skipped (delivery
// continues in the outbox); `cancelled` = stopped by staff; `failed` =
// stopped by the system (see `status_reason`).
export const whatsappCampaignStatusEnum = pgEnum("whatsapp_campaign_status", [
  "scheduled",
  "running",
  "completed",
  "cancelled",
  "failed",
]);

export const whatsappCampaign = pgTable(
  "whatsapp_campaign",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text().notNull(),
    connectionId: text()
      .notNull()
      .references(() => channelConnection.id, { onDelete: "cascade" }),
    // Null once the template is deleted: the campaign then stops.
    templateId: text().references(() => whatsappTemplate.id, {
      onDelete: "set null",
    }),
    // What every recipient gets, fixed when the campaign is created.
    templateName: text().notNull(),
    templateLanguage: text().notNull(),
    parameters: jsonb().$type<string[]>().notNull().default([]),
    // Resolved when the campaign starts; null once the segment is deleted.
    segmentId: text().references(() => contactSegment.id, {
      onDelete: "set null",
    }),
    status: whatsappCampaignStatusEnum().notNull().default("scheduled"),
    scheduledAt: timestamp().notNull(),
    startedAt: timestamp(),
    completedAt: timestamp(),
    // Why it failed, or why a running campaign is waiting (messaging limit).
    statusReason: text(),
    recipientCount: integer().notNull().default(0),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index("whatsapp_campaign_workspace_created_idx").on(
      t.workspaceId,
      t.createdAt,
    ),
    // The worker's scan for due and running campaigns.
    index("whatsapp_campaign_status_scheduled_idx").on(t.status, t.scheduledAt),
    index("whatsapp_campaign_connection_idx").on(t.connectionId),
    index("whatsapp_campaign_template_idx").on(t.templateId),
    index("whatsapp_campaign_segment_idx").on(t.segmentId),
    index("whatsapp_campaign_created_by_idx").on(t.createdBy),
  ],
);

// `pending` = not queued yet; `queued` = its message is in the outbox (the
// message's own status says sent, delivered, read or failed); `skipped` =
// never sent (see `skip_reason`, e.g. `contact_opted_out`).
export const whatsappCampaignRecipientStatusEnum = pgEnum(
  "whatsapp_campaign_recipient_status",
  ["pending", "queued", "skipped"],
);

export const whatsappCampaignRecipient = pgTable(
  "whatsapp_campaign_recipient",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    campaignId: text()
      .notNull()
      .references(() => whatsappCampaign.id, { onDelete: "cascade" }),
    contactId: text().notNull(),
    status: whatsappCampaignRecipientStatusEnum().notNull().default("pending"),
    skipReason: text(),
    messageId: text().references(() => message.id, { onDelete: "set null" }),
    queuedAt: timestamp(),
    // The customer's first message after this send (reply window).
    repliedAt: timestamp(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    // Tenant-qualified: a recipient can never point at another workspace's
    // contact; erasing the contact removes its recipient rows.
    foreignKey({
      name: "whatsapp_campaign_recipient_contact_workspace_fk",
      columns: [t.contactId, t.workspaceId],
      foreignColumns: [contact.id, contact.workspaceId],
    }).onDelete("cascade"),
    // One row per contact per campaign: starting twice adds nobody twice.
    uniqueIndex("whatsapp_campaign_recipient_campaign_contact_idx").on(
      t.campaignId,
      t.contactId,
    ),
    index("whatsapp_campaign_recipient_campaign_status_idx").on(
      t.campaignId,
      t.status,
    ),
    // Messaging limit: unique contacts queued in the last 24h.
    index("whatsapp_campaign_recipient_workspace_queued_idx").on(
      t.workspaceId,
      t.queuedAt,
    ),
    index("whatsapp_campaign_recipient_contact_idx").on(t.contactId),
    index("whatsapp_campaign_recipient_message_idx").on(t.messageId),
  ],
);

export const whatsappCampaignRelations = relations(
  whatsappCampaign,
  ({ one, many }) => ({
    workspace: one(organization, {
      fields: [whatsappCampaign.workspaceId],
      references: [organization.id],
    }),
    connection: one(channelConnection, {
      fields: [whatsappCampaign.connectionId],
      references: [channelConnection.id],
    }),
    recipients: many(whatsappCampaignRecipient),
  }),
);

export const whatsappCampaignRecipientRelations = relations(
  whatsappCampaignRecipient,
  ({ one }) => ({
    campaign: one(whatsappCampaign, {
      fields: [whatsappCampaignRecipient.campaignId],
      references: [whatsappCampaign.id],
    }),
    contact: one(contact, {
      fields: [whatsappCampaignRecipient.contactId],
      references: [contact.id],
    }),
  }),
);
