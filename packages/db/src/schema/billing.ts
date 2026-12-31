import { relations } from "drizzle-orm";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

import { generateId } from "@workspace/shared/utils";

import {
  createInsertSchema,
  createSelectSchema,
  createUpdateSchema,
} from "../lib/zod";
import { organization, user } from "./auth";

import type * as z from "zod";

export const subscriptionStatusEnum = pgEnum("subscription_status", [
  "active",
  "canceled",
  "incomplete",
  "incomplete_expired",
  "past_due",
  "paused",
  "trialing",
  "unpaid",
]);

export const paymentStatusEnum = pgEnum("payment_status", [
  "pending",
  "succeeded",
  "failed",
  "refunded",
]);

export const customer = pgTable(
  "customer",
  {
    id: text().primaryKey().$defaultFn(generateId),
    referenceId: text().notNull(),
    externalId: text().notNull(),
    provider: text().notNull(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    unique().on(t.referenceId, t.provider),
    unique().on(t.externalId, t.provider),
  ],
);

export const subscription = pgTable(
  "subscription",
  {
    id: text().primaryKey().$defaultFn(generateId),
    customerId: text()
      .references(() => customer.id, {
        onDelete: "cascade",
      })
      .notNull(),
    externalId: text().notNull(),
    variantId: text().notNull(),
    status: subscriptionStatusEnum().notNull(),
    store: text().notNull(),
    periodStartsAt: timestamp().notNull(),
    periodEndsAt: timestamp().notNull(),
    trialStartsAt: timestamp(),
    trialEndsAt: timestamp(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    unique().on(t.externalId, t.store),
    index("subscription_customerId_idx").on(t.customerId),
  ],
);

export const order = pgTable(
  "order",
  {
    id: text().primaryKey().$defaultFn(generateId),
    customerId: text()
      .references(() => customer.id, {
        onDelete: "cascade",
      })
      .notNull(),
    externalId: text().notNull(),
    variantId: text().notNull(),
    status: paymentStatusEnum().notNull(),
    store: text().notNull(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    unique().on(t.externalId, t.store),
    index("order_customerId_idx").on(t.customerId),
  ],
);

/**
 * Lifecycle of one hosted invoice (one plan period); the transition table and
 * its effect on the period live in billing-web `providers/moyasar/lifecycle.ts`.
 */
export const paymentAttemptStatusEnum = pgEnum("payment_attempt_status", [
  "pending",
  "paid",
  "failed",
  "refunded",
  "voided",
  "rejected",
  "partially_refunded",
  "expired",
]);

/**
 * One server-priced checkout for a gateway provider that has no native
 * subscriptions (Moyasar). The provider invoice id binds a webhook back to the
 * tenant; money is integer minor units (halalas for SAR), never floats.
 */
export const paymentAttempt = pgTable(
  "payment_attempt",
  {
    id: text().primaryKey().$defaultFn(generateId),
    provider: text().notNull(),
    referenceId: text().notNull(),
    variantId: text().notNull(),
    amount: integer().notNull(),
    currency: text().notNull(),
    /** Recurring interval of the purchased period; null for one-time. */
    interval: text(),
    status: paymentAttemptStatusEnum().notNull().default("pending"),
    providerInvoiceId: text(),
    /** Hosted page where the payer pays the invoice (renewals show it). */
    providerInvoiceUrl: text(),
    providerPaymentId: text(),
    failureReason: text(),
    subscriptionId: text().references(() => subscription.id, {
      onDelete: "set null",
    }),
    orderId: text().references(() => order.id, { onDelete: "set null" }),
    /**
     * Renewal invoice: the paid period (subscription row) this attempt
     * renews. At most one renewal invoice per period (unique).
     */
    renewsSubscriptionId: text().references(() => subscription.id, {
      onDelete: "set null",
    }),
    paidAt: timestamp(),
    /** Cumulative refunded amount of the paying payment (minor units). */
    refundedAmount: integer().notNull().default(0),
    /** Reconciliation schedule: due when null or in the past (also the claim lease). */
    nextReconcileAt: timestamp(),
    /** Consecutive provider errors while reconciling; drives the backoff. */
    reconcileFailures: integer().notNull().default(0),
    /** Token of the worker that holds the current lease; fences its writes. */
    reconcileClaim: text(),
    /** When reconciliation expired the invoice; set once, never cleared. */
    expiredAt: timestamp(),
    /**
     * Renewal invoice: when the payer was warned that the lapsed period
     * downgrades to Free; set once, so the warning is sent at most once.
     */
    downgradeWarnedAt: timestamp(),
    /**
     * Priced at the Founding-50 price (#689): a checkout that holds or
     * reserves the workspace's `founding_seat`, or a renewal inside its
     * 24 months. On Stripe: a refunded invoice that carried the coupon.
     */
    founding: boolean().notNull().default(false),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    unique().on(t.provider, t.providerInvoiceId),
    unique().on(t.provider, t.providerPaymentId),
    unique().on(t.renewsSubscriptionId),
    index("payment_attempt_reference_idx").on(t.referenceId),
    check("payment_attempt_amount_positive", sql`${t.amount} > 0`),
  ],
);

export const paymentEventTypeEnum = pgEnum("payment_event_type", [
  "confirmed",
  "refunded",
  "voided",
  "failed",
  "rejected",
]);

/**
 * Append-only ledger of provider money movements on our payment attempts:
 * one row per real event, deduplicated by (payment, type, cumulative refunded
 * amount), so retries and out-of-order deliveries never add a second row. The
 * source for tax documents (a credit note needs the refunded amount and the
 * original payment). Tenant-scoped by `referenceId`; no card data.
 */
export const paymentEvent = pgTable(
  "payment_event",
  {
    id: text().primaryKey().$defaultFn(generateId),
    provider: text().notNull(),
    referenceId: text().notNull(),
    attemptId: text().notNull(),
    providerPaymentId: text().notNull(),
    type: paymentEventTypeEnum().notNull(),
    /** Money moved by this event (a refund row holds only its own delta). */
    amount: integer().notNull(),
    /** The payment's cumulative refunded amount after this event. */
    refundedTotal: integer().notNull().default(0),
    currency: text().notNull(),
    /** `granted` | `ended` | `none`: what the event did to the plan period. */
    periodEffect: text().notNull().default("none"),
    reason: text(),
    /** When the provider says it happened (falls back to the time we saw it). */
    occurredAt: timestamp().notNull(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.provider, t.providerPaymentId, t.type, t.refundedTotal),
    index("payment_event_reference_idx").on(t.referenceId, t.occurredAt),
    index("payment_event_attempt_idx").on(t.attemptId),
    check("payment_event_amount_nonnegative", sql`${t.amount} >= 0`),
  ],
);

/**
 * Message credits ledger (#412): one row per grant of extra monthly AI
 * credits to a workspace (today only paid top-up packs). Credits raise the
 * workspace's monthly allowance while `grantedAt <= now < expiresAt` and the
 * grant is not revoked (its payment refunded or voided). One grant per
 * provider payment (unique), so a redelivered webhook never adds twice.
 * Tenant-scoped by `workspaceId`; read and written only with it.
 */
export const messageCredit = pgTable(
  "message_credit",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text().notNull(),
    credits: integer().notNull(),
    /** `top_up`: a purchased pack. */
    source: text().notNull().default("top_up"),
    /** The top-up pack id from the billing config. */
    variantId: text().notNull(),
    provider: text().notNull(),
    providerPaymentId: text().notNull(),
    attemptId: text(),
    grantedAt: timestamp().notNull(),
    expiresAt: timestamp().notNull(),
    revokedAt: timestamp(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.provider, t.providerPaymentId),
    index("message_credit_workspace_expires_idx").on(
      t.workspaceId,
      t.expiresAt,
    ),
    check("message_credit_credits_positive", sql`${t.credits} > 0`),
  ],
);

/**
 * Monthly quota emails sent (#414): one row per workspace, period and
 * threshold percent (80, 100). The period is the UTC month and the limits the
 * email was about (`YYYY-MM:<credits>/<conversations>`, #1028), so a raised
 * limit warns again; rows from before that hold the month alone, and the email
 * that credits ran out ends in `:credits`. The unique
 * key makes each email at most once per period, even when turns race.
 * The trial-ending email (#1065) claims each email here too: the period is
 * `trial:<user id>`, the threshold the days before it (3), or 0 for when the
 * address was last refused.
 */
export const quotaNotice = pgTable(
  "quota_notice",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text().notNull(),
    period: text().notNull(),
    threshold: integer().notNull(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [unique().on(t.workspaceId, t.period, t.threshold)],
);

/** Why a store cancels (issue #585): one reason, asked once per cancel. */
export const cancelReasonEnum = pgEnum("cancel_reason", [
  "price",
  "not_enough_value",
  "missing_feature",
  "switching_tool",
  "other",
]);

/**
 * What the cancel flow ended in: the renewal stopped, a cheaper plan, or
 * (portal providers) the payer was sent to finish the cancel there.
 */
export const cancelOutcomeEnum = pgEnum("cancel_outcome", [
  "canceled",
  "downgraded",
  // Reason stored; the payer still has to cancel in the provider's portal.
  "portal_pending",
]);

/**
 * The cancel flow's exit survey and outcome (issue #585), one row per paid
 * period (unique): a downgrade can still become a cancel. `canceled` stops
 * the period's renewal; `downgraded` renews it at `downgradeVariantId`.
 * `winBackAt` claims the win-back email once (`winBackResult` says whether
 * it went out). Tenant-scoped by `workspaceId`; cascades with the period.
 */
export const subscriptionCancellation = pgTable(
  "subscription_cancellation",
  {
    id: text().primaryKey().$defaultFn(generateId),
    workspaceId: text().notNull(),
    subscriptionId: text()
      .references(() => subscription.id, { onDelete: "cascade" })
      .notNull(),
    /** The plan variant of the period when the store left. */
    variantId: text().notNull(),
    reason: cancelReasonEnum().notNull(),
    /** Free text, only for `other`. */
    details: text(),
    outcome: cancelOutcomeEnum().notNull(),
    /** The cheaper variant the next period renews at (`downgraded`). */
    downgradeVariantId: text(),
    /** The language of the win-back email (the canceller's UI locale). */
    locale: text().notNull(),
    /** When the canceled period ends (access stays until then). */
    periodEndsAt: timestamp().notNull(),
    /** Set once when the win-back pass claims the row. */
    winBackAt: timestamp(),
    /** `sent`, or why not: `resubscribed`, `unsubscribed`. */
    winBackResult: text(),
    createdAt: timestamp().notNull().defaultNow(),
    updatedAt: timestamp()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    unique().on(t.subscriptionId),
    index("subscription_cancellation_workspace_idx").on(
      t.workspaceId,
      t.createdAt,
    ),
    index("subscription_cancellation_win_back_idx").on(t.outcome, t.createdAt),
    check(
      "subscription_cancellation_details_length",
      sql`${t.details} is null or char_length(${t.details}) <= 500`,
    ),
  ],
);

/**
 * Billing marketing emails a user opted out of (issue #585), by topic
 * (`win_back`). Written by the List-Unsubscribe one-click link; cascades
 * with the account.
 */
export const billingEmailOptOut = pgTable(
  "billing_email_opt_out",
  {
    id: text().primaryKey().$defaultFn(generateId),
    userId: text()
      .references(() => user.id, { onDelete: "cascade" })
      .notNull(),
    topic: text().notNull(),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [unique().on(t.userId, t.topic)],
);

/**
 * Store identities that already had a free trial (#669): a Salla merchant,
 * a Zid store or a WhatsApp number (id and E.164), so a new email cannot get
 * a second trial for the same store. Only an HMAC of `<kind>:<id>` under a server
 * key is kept (`api` module `billing/trial-identity`), and it outlives the
 * workspace (`workspaceId` goes null), like the user's `trialRedeemedAt`.
 */
export const trialRedemption = pgTable(
  "trial_redemption",
  {
    identityHash: text().primaryKey(),
    /** The workspace whose trial redeemed it; it may reconnect the store. */
    workspaceId: text().references(() => organization.id, {
      onDelete: "set null",
    }),
    redeemedAt: timestamp().notNull().defaultNow(),
  },
  (t) => [index("trial_redemption_workspace_idx").on(t.workspaceId)],
);

/**
 * Founding-50 seats (#689): the first `FOUNDING_OFFER.stores` paying
 * stores pay the founding price for 24 months on the plan they bought.
 * The seat number is the key and the check bounds it, so two checkouts
 * racing for the last seat cannot both hold it. One seat per workspace and
 * per store identity (both unique), so one business cannot hold several by
 * opening workspaces. A checkout reserves a seat (`startsAt` null) once,
 * until its invoice expires (never extended); the first paid founding
 * checkout starts it. A started seat outlives the workspace (`workspaceId`
 * goes null, `identityHash` stays): it was one of the 50.
 */
export const foundingSeat = pgTable(
  "founding_seat",
  {
    seat: integer().primaryKey(),
    workspaceId: text()
      .unique()
      .references(() => organization.id, { onDelete: "set null" }),
    /**
     * The `store_identity` hash the seat was claimed with: a store holds
     * one seat, whatever workspace it is connected to.
     */
    identityHash: text().unique(),
    /** The plan the founding price is locked to. */
    planId: text().notNull(),
    /**
     * The checkout that reserved it, then the founding payment it rests on
     * (rebound to another kept one when that payment is refunded).
     */
    attemptId: text(),
    /** A seat granted by staff and not paid yet holds 9999-12-31 (#1033). */
    reservedAt: timestamp().notNull().defaultNow(),
    /** When the first founding payment was made; null while reserved. */
    startsAt: timestamp(),
    /**
     * `startsAt` + 24 months: a period ending after this (plus a 7-day
     * margin for month-end clamping) pays list price.
     */
    endsAt: timestamp(),
  },
  (t) => [
    check("founding_seat_number", sql`${t.seat} between 1 and 50`),
    check(
      "founding_seat_window",
      sql`(${t.startsAt} is null) = (${t.endsAt} is null)`,
    ),
  ],
);

/**
 * Store identities a workspace has proven it controls (#689): a Salla
 * merchant or Zid store connected by OAuth, or a live WhatsApp number whose
 * token Meta confirmed. Recorded where the connect flows key trials
 * (`claimTrialIdentities`), with the same HMAC as `trial_redemption`. A
 * Founding-50 seat needs one; deleted with the workspace.
 */
export const storeIdentity = pgTable(
  "store_identity",
  {
    workspaceId: text()
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    identityHash: text().notNull(),
    verifiedAt: timestamp().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.identityHash] }),
    index("store_identity_hash_idx").on(t.identityHash),
  ],
);

export const customerRelations = relations(customer, ({ many }) => ({
  subscriptions: many(subscription),
  orders: many(order),
}));

export const subscriptionRelations = relations(subscription, ({ one }) => ({
  customer: one(customer, {
    fields: [subscription.customerId],
    references: [customer.id],
  }),
}));

export const orderRelations = relations(order, ({ one }) => ({
  customer: one(customer, {
    fields: [order.customerId],
    references: [customer.id],
  }),
}));

export const insertCustomerSchema = createInsertSchema(customer);
export const selectCustomerSchema = createSelectSchema(customer);
export const updateCustomerSchema = createUpdateSchema(customer);

export const insertSubscriptionSchema = createInsertSchema(subscription);
export const selectSubscriptionSchema = createSelectSchema(subscription);
export const updateSubscriptionSchema = createUpdateSchema(subscription);

export const insertOrderSchema = createInsertSchema(order);
export const selectOrderSchema = createSelectSchema(order);
export const updateOrderSchema = createUpdateSchema(order);

export type SelectCustomer = z.infer<typeof selectCustomerSchema>;
export type InsertCustomer = z.infer<typeof insertCustomerSchema>;
export type UpdateCustomer = z.infer<typeof updateCustomerSchema>;

export type SelectSubscription = z.infer<typeof selectSubscriptionSchema>;
export type InsertSubscription = z.infer<typeof insertSubscriptionSchema>;
export type UpdateSubscription = z.infer<typeof updateSubscriptionSchema>;

export type SelectPaymentAttempt = typeof paymentAttempt.$inferSelect;
export type InsertPaymentAttempt = typeof paymentAttempt.$inferInsert;

export type SelectPaymentEvent = typeof paymentEvent.$inferSelect;
export type InsertPaymentEvent = typeof paymentEvent.$inferInsert;

export type SelectMessageCredit = typeof messageCredit.$inferSelect;
export type InsertMessageCredit = typeof messageCredit.$inferInsert;

export type SelectSubscriptionCancellation =
  typeof subscriptionCancellation.$inferSelect;
export type InsertSubscriptionCancellation =
  typeof subscriptionCancellation.$inferInsert;

export type SelectOrder = z.infer<typeof selectOrderSchema>;
export type InsertOrder = z.infer<typeof insertOrderSchema>;
export type UpdateOrder = z.infer<typeof updateOrderSchema>;

export type SelectFoundingSeat = typeof foundingSeat.$inferSelect;
export type SelectStoreIdentity = typeof storeIdentity.$inferSelect;
