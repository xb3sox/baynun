import { Currency } from "@workspace/billing";
import { getCustomersByReferenceId } from "@workspace/billing/server";
import { and, eq, isNull } from "@workspace/db";
import { foundingSeat } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { quotePlansWith } from "../quote";
import { BillingProvider } from "../types";
import { CHECKOUT_TTL_MS, FOUNDING_METADATA_KEY } from "./founding";
import { stripe } from "./sdk";

import type { BillingProviderStrategy } from "../types";

/**
 * SAR totals include the published VAT, which this code does not ask Stripe
 * to add: checkout compares and refuses if Stripe's own total differs.
 */
export const quotePlans: BillingProviderStrategy["quotePlans"] = (
  referenceId,
) =>
  quotePlansWith(referenceId, {
    invoiceTtlMs: CHECKOUT_TTL_MS,
    discountsUsedSeat: false,
    currencies: [Currency.SAR, Currency.USD],
  });

/**
 * Binds the workspace's unpaid seat to its new session. Waits for a seat
 * being taken back (#1033); false when it is gone, so the session must not
 * be handed out.
 */
export const bindStripeFounding = async (
  referenceId: string,
  sessionId: string,
) => {
  const bound = await db.transaction((tx) =>
    tx
      .update(foundingSeat)
      .set({ attemptId: sessionId })
      .where(
        and(
          eq(foundingSeat.workspaceId, referenceId),
          isNull(foundingSeat.startsAt),
        ),
      )
      .returning({ seat: foundingSeat.seat }),
  );
  return bound.length > 0;
};

/**
 * The caller holds the seat's row and the workspace's audit chain while
 * these calls run: each gives up soon, once (per-request SDK options).
 */
const BRIEF = { timeout: 5_000, maxNetworkRetries: 0 };

/**
 * Expires the open founding sessions, then looks for a paid one whose
 * webhook has not started the seat yet. In this order: a session paid
 * meanwhile cannot be expired and shows up as complete.
 */
export const closeFoundingCheckouts: BillingProviderStrategy["closeFoundingCheckouts"] =
  async (referenceId) => {
    const customers = await getCustomersByReferenceId(referenceId, {
      provider: BillingProvider.STRIPE,
    });
    for (const { externalId } of customers) {
      const sessions = (status: "open" | "complete") =>
        stripe().checkout.sessions.list(
          { customer: externalId, status, limit: 100 },
          BRIEF,
        );
      for await (const session of sessions("open")) {
        if (session.metadata?.[FOUNDING_METADATA_KEY]) {
          await stripe()
            .checkout.sessions.expire(session.id, undefined, BRIEF)
            .catch(refuseIfNotOpen);
        }
      }
      for await (const session of sessions("complete")) {
        if (!session.metadata?.[FOUNDING_METADATA_KEY]) continue;
        const id =
          typeof session.subscription === "string"
            ? session.subscription
            : session.subscription?.id;
        const status = id
          ? (await stripe().subscriptions.retrieve(id, undefined, BRIEF)).status
          : null;
        // An earlier founding subscription that is over does not count.
        if (status !== "canceled" && status !== "incomplete_expired") {
          refusePaymentInProgress();
        }
      }
    }
  };

/** Stripe expires only an open session; no answer says nothing about it. */
const refuseIfNotOpen = (error: unknown): never => {
  if (
    error instanceof Error &&
    "type" in error &&
    error.type === "StripeInvalidRequestError"
  ) {
    return refusePaymentInProgress();
  }
  throw error;
};

const refusePaymentInProgress = (): never => {
  throw new HttpException(HttpStatusCode.CONFLICT, {
    code: "billing:error.foundingPaymentInProgress",
  });
};
