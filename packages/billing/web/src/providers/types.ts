import { GetUsagePayload } from "../schema/usage";

import type { CheckoutPayload, GetBillingPortalPayload } from "../schema";
import type { FoundingReason } from "./moyasar/founding";
import type { db } from "@workspace/db/server";

/** The transaction a payment state change commits in. */
export type BillingTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Runs inside the payment's transaction: throwing rolls the state change
 * back, so the provider retries and the event is never lost.
 */
export type PaymentEventCallback = (
  event: BillingPaymentEvent,
  tx: BillingTx,
) => Promise<void> | void;

export interface BillingUser {
  id: string;
  email: string;
}

/** Which path observed the provider state: a webhook or the reconciliation job. */
export type PaymentEventSource = "webhook" | "reconcile";

/**
 * Provider-neutral record of a verified payment state change, emitted for
 * audit trails and later billing slices (renewals, invoices). Emitted once
 * per new `payment_event` ledger row (plus `payment.expired` for an invoice
 * that expired unpaid). Never carries card data or secrets.
 */
export interface BillingPaymentEvent {
  type:
    | "payment.confirmed"
    | "payment.failed"
    | "payment.refunded"
    | "payment.voided"
    | "payment.rejected"
    | "payment.expired";
  provider: BillingProvider;
  /**
   * The `payment_event` ledger row behind this event (absent only for
   * `payment.expired`). Tax documents key on it.
   */
  eventId?: string;
  referenceId: string;
  attemptId: string;
  /** Null only for `payment.expired` (no payment captured). */
  paymentId: string | null;
  variantId: string;
  /** Integer minor units (halalas for SAR); a refund carries its own delta. */
  amount: number;
  currency: string;
  /** Cumulative refunded amount of the payment after this event. */
  refundedTotal?: number;
  /** What the event did to the plan period. */
  periodEffect?: "granted" | "ended" | "none";
  /** Provider timestamp of the event (ISO 8601). */
  occurredAt?: string;
  source?: PaymentEventSource;
  /** Which server-side check failed (`rejected`), or why it expired. */
  reason?: string;
}

export interface WebhookCallbacks {
  onCheckoutSessionCompleted?: (sessionId: string) => Promise<void> | void;
  onSubscriptionCreated?: (subscriptionId: string) => Promise<void> | void;
  onSubscriptionUpdated?: (subscriptionId: string) => Promise<void> | void;
  onSubscriptionDeleted?: (subscriptionId: string) => Promise<void> | void;
  onEvent?: (event: unknown) => Promise<void> | void;
  onPaymentEvent?: PaymentEventCallback;
}

/** A period the cancel flow (issue #585) acts on. */
export interface CancelSubscriptionInput {
  /** Our `subscription` row id. */
  subscriptionId: string;
  /** The provider's id for it. */
  externalId: string;
  referenceId: string;
  user: BillingUser;
  /** Where a provider portal sends the payer back. */
  redirectUrl: string;
}

/** What the cancel flow can offer instead of cancelling. */
export interface RetentionOffers {
  /** No provider here has pause logic yet, so this is false everywhere. */
  pause: boolean;
  /** A cheaper plan at the next renewal (a renewal we price ourselves). */
  downgrade: boolean;
}

/**
 * Providers whose cancel and plan changes live in their hosted portal: the
 * cancel flow records the survey, then sends the payer there to finish.
 */
export const PORTAL_RETENTION: Pick<
  BillingProviderStrategy,
  "retention" | "canChangeRenewal" | "checkCancelable"
> = {
  retention: { pause: false, downgrade: false },
  // Typed by the contract so callers passing ids still type-check.
  canChangeRenewal: () => Promise.resolve(false),
  checkCancelable: () => Promise.resolve(),
};

/** What one plan variant costs the workspace now, in minor units. */
export interface PlanQuote {
  variantId: string;
  /** Before VAT. */
  net: number;
  /** Null where no VAT is added (USD). */
  vat: number | null;
  /** What checkout charges for the first period, or it refuses. */
  total: number;
  isFounding: boolean;
}

/** The price shown before the customer leaves for the hosted checkout. */
export interface PlanQuotes {
  reason: FoundingReason;
  /** How long the founding price is locked. */
  months: number;
  /** The plan and end of a seat already paid. */
  planId: string | null;
  endsAt: Date | null;
  /** A store that cancels and subscribes again pays the list price. */
  isLostOnCancel: boolean;
  quotes: PlanQuote[];
}

/** Providers that cannot be selected and know no Founding-50 (#1033). */
export const NO_FOUNDING: Pick<
  BillingProviderStrategy,
  "quotePlans" | "closeFoundingCheckouts"
> = {
  quotePlans: () => Promise.reject(new Error("price quotes not supported")),
  closeFoundingCheckouts: () => Promise.resolve(),
};

export interface BillingProviderStrategy {
  provider: BillingProvider;
  webhookHandler: (
    req: Request,
    callbacks?: WebhookCallbacks,
  ) => Promise<Response>;
  checkout: (
    input: CheckoutPayload & { user: BillingUser },
  ) => Promise<{ url: string | null }>;
  /**
   * The plan prices this workspace would pay now, decided on the server as
   * checkout does, without reserving anything.
   */
  quotePlans: (referenceId: string) => Promise<PlanQuotes>;
  /**
   * Makes the workspace's open founding checkouts unpayable (a seat taken
   * back, #1033). Throws (409) when one was paid already.
   */
  closeFoundingCheckouts: (referenceId: string) => Promise<void>;
  getBillingPortal: (
    input: GetBillingPortalPayload & { user: BillingUser },
  ) => Promise<{ url: string | null }>;
  updateSubscription: (
    id: string,
    data: Partial<{
      quantity: number;
    }>,
  ) => Promise<void>;
  recordUsage: (input: {
    externalId: string;
    quantity: number;
    event?: string;
    timestamp?: Date;
  }) => Promise<{ recorded: boolean }>;
  getUsage: (
    input: Omit<GetUsagePayload, "referenceId"> & { externalId: string },
  ) => Promise<{ usage: number; start: Date; end: Date }>;
  retention: RetentionOffers;
  /**
   * Stops the period's renewal; access lasts to the period end. A `url` is
   * the provider portal where the payer finishes the cancel. Throws only
   * while nothing was changed at the provider (the caller then drops its
   * answer); once an invoice is closed it returns.
   */
  cancelSubscription: (
    input: CancelSubscriptionInput,
  ) => Promise<{ url: string | null }>;
  /**
   * Whether the period can still renew at another variant (no renewal yet).
   * Called with the cancel flow's transaction, which holds the period's row
   * lock (the renewal pass takes the same lock before writing a renewal).
   */
  canChangeRenewal: (
    subscriptionId: string,
    tx?: BillingTx,
  ) => Promise<boolean>;
  /**
   * Throws (409) when the period's renewal can no longer be stopped: it is
   * being issued right now, or already paid. Called under the row lock.
   */
  checkCancelable: (subscriptionId: string, tx: BillingTx) => Promise<void>;
}

export const BillingProvider = {
  STRIPE: "stripe",
  LEMON_SQUEEZY: "lemon-squeezy",
  POLAR: "polar",
  DODO_PAYMENTS: "dodo-payments",
  MOYASAR: "moyasar",
} as const;

export type BillingProvider =
  (typeof BillingProvider)[keyof typeof BillingProvider];
