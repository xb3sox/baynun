import {
  boolean,
  index,
  integer,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { generateId } from "@workspace/shared/utils";

import { organization, user } from "./auth";
import { contact } from "./conversations";
import { dataSource } from "./knowledge";

/**
 * Outbound webhooks and the public API (issue #75).
 *
 * A workspace registers HTTPS endpoints; domain events are written to
 * `outbox_event` in the same transaction as the change they describe, one
 * row per subscribed endpoint, and the worker delivers them (signed,
 * retried with exponential backoff, dead-lettered after a maximum number of
 * attempts).
 */
export const webhookEndpointOriginEnum = pgEnum("webhook_endpoint_origin", [
  "dashboard",
  "api",
]);

export const webhookEndpoint = pgTable(
  "webhook_endpoint",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    url: text().notNull(),
    description: text(),
    /** Subscribed event types; the worker only receives these. */
    events: text().array().notNull(),
    /** Signing secret, encrypted with the workspace secrets vault. */
    encryptedSecret: text().notNull(),
    enabled: boolean().notNull().default(true),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    /**
     * Where the endpoint was added. Durable, unlike `createdBy` (nulled when
     * the user is deleted): an API key only removes `api` endpoints.
     */
    origin: webhookEndpointOriginEnum().notNull().default("dashboard"),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index("webhook_endpoint_workspace_idx").on(t.workspaceId)],
);

export const outboxEventStatusEnum = pgEnum("outbox_event_status", [
  "pending",
  "delivered",
  "dead",
]);

/**
 * One delivery of one event to one endpoint. `eventId` and `body` are fixed
 * at enqueue time, so every retry sends the same bytes and the same id (the
 * receiver's idempotency key); only the signature timestamp changes.
 */
export const outboxEvent = pgTable(
  "outbox_event",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    endpointId: text()
      .notNull()
      .references(() => webhookEndpoint.id, { onDelete: "cascade" }),
    eventId: text().notNull(),
    type: text().notNull(),
    body: text().notNull(),
    /**
     * The contact this is about, written when its conversation is deleted
     * (retention, agent delete) so a contact erase still finds it (#1027).
     */
    contactId: text().references(() => contact.id, { onDelete: "set null" }),
    status: outboxEventStatusEnum().notNull().default("pending"),
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp().notNull().defaultNow(),
    /** Lease: a claimed row is not claimed again before this passes. */
    lockedUntil: timestamp(),
    lastAttemptAt: timestamp(),
    lastStatusCode: integer(),
    lastError: text(),
    deliveredAt: timestamp(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("outbox_event_endpoint_event_idx").on(t.endpointId, t.eventId),
    index("outbox_event_status_next_idx").on(t.status, t.nextAttemptAt),
    index("outbox_event_endpoint_created_idx").on(t.endpointId, t.createdAt),
    index("outbox_event_workspace_idx").on(t.workspaceId),
    index("outbox_event_contact_idx").on(t.contactId),
  ],
);

/**
 * Public API keys. Only a SHA-256 hash of the key is stored; the plaintext
 * is shown once at creation. `prefix` is the non-secret start of the key,
 * kept so people can tell keys apart.
 */
export const apiKey = pgTable(
  "api_key",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text().notNull(),
    prefix: text().notNull(),
    keyHash: text().notNull(),
    /** Empty means unrestricted (keys from before scopes existed). */
    scopes: text().array().notNull().default([]),
    createdBy: text().references(() => user.id, { onDelete: "set null" }),
    lastUsedAt: timestamp(),
    revokedAt: timestamp(),
    /** #914: refused from this time on. Null never expires (older keys). */
    expiresAt: timestamp(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("api_key_hash_idx").on(t.keyHash),
    index("api_key_workspace_idx").on(t.workspaceId),
  ],
);

/**
 * Which workspace a Shopify shop is connected to (#577). The token and the
 * shop domain stay in the encrypted vault (`integration:shopify:*`); this row
 * is the plaintext owner that webhooks are routed by. The unique indexes
 * keep one workspace per shop (the newest authorization takes over) and one
 * shop per workspace. Created and deleted with the vault rows.
 */
export const shopifyConnection = pgTable(
  "shopify_connection",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** Normalized `<store>.myshopify.com`. */
    shop: text().notNull(),
    /**
     * When the owner authorized the app, taken before the OAuth code
     * exchange. A shop webhook triggered at or before it is about an
     * earlier install (e.g. the uninstall a disconnect queued).
     */
    authorizedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("shopify_connection_shop_idx").on(t.shop),
    uniqueIndex("shopify_connection_workspace_idx").on(t.workspaceId),
  ],
);

export const sallaStoreEventTypeEnum = pgEnum("salla_store_event_type", [
  "order_created",
  "cart_abandoned",
]);

/**
 * Store events a connected Salla store sent (issue #99): new orders and
 * abandoned carts, as a short summary (never the raw payload). One row per
 * order or cart: a retried or repeated delivery updates it, never adds one.
 * The customer's name, phone (digits) and email are contact data: a contact
 * erase removes the rows that match them, and a Salla uninstall or
 * disconnect removes every row of the workspace.
 */
export const sallaStoreEvent = pgTable(
  "salla_store_event",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    type: sallaStoreEventTypeEnum().notNull(),
    merchantId: text().notNull(),
    /** Salla's id of the order or cart. */
    resourceId: text().notNull(),
    /** The order number customers see (orders only). */
    reference: text(),
    /** Order status slug (orders only). */
    status: text(),
    total: numeric({ precision: 14, scale: 2, mode: "number" }),
    currency: text(),
    itemCount: integer(),
    customerName: text(),
    /** Digits only, with the country code. */
    customerPhone: text(),
    /** Lowercase. */
    customerEmail: text(),
    /** Where the customer finishes an abandoned cart. */
    checkoutUrl: text(),
    /** When Salla says the event happened (else when it arrived). */
    occurredAt: timestamp().notNull(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("salla_store_event_workspace_resource_idx").on(
      t.workspaceId,
      t.type,
      t.resourceId,
    ),
    index("salla_store_event_workspace_occurred_idx").on(
      t.workspaceId,
      t.occurredAt,
    ),
  ],
);

/**
 * A synced Salla store to read again (issue #99): Salla reported a product
 * change. One row per knowledge source. The product webhook only writes
 * this row, never a job; the scheduler tick (and the end of a run of the
 * source) turns it into a run, and a run deletes it right before it reads
 * the store, so a row still here was asked for after the last read.
 * `requestedAt` is the first change not read yet: the run waits a little
 * after it, so a burst of changes is read once. Keyed by source alone, so
 * synced Zid stores (issue #100) use it too.
 */
export const sallaResyncRequest = pgTable("salla_resync_request", {
  sourceId: text()
    .primaryKey()
    .references(() => dataSource.id, { onDelete: "cascade" }),
  workspaceId: text()
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  requestedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export type SelectWebhookEndpoint = typeof webhookEndpoint.$inferSelect;
export type SelectOutboxEvent = typeof outboxEvent.$inferSelect;
export type SelectApiKey = typeof apiKey.$inferSelect;
export type SelectSallaStoreEvent = typeof sallaStoreEvent.$inferSelect;
