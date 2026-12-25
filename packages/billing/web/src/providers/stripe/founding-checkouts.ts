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
 * The caller holds the seat's row and the workspace's audit chain while the
 * calls to Stripe run, so all of them together get this long.
 */
const CLOSE_TIMEOUT_MS = 8_000;

const tooSlow = () => new Error("Stripe did not close the checkouts in time");

export const closeFoundingCheckouts: BillingProviderStrategy["closeFoundingCheckouts"] =
  async (referenceId) => {
    const deadline = Date.now() + CLOSE_TIMEOUT_MS;
    let timer: NodeJS.Timeout | undefined;
    // The SDK's timeout is per request, and one list can take several.
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(tooSlow()), CLOSE_TIMEOUT_MS);
    });
    try {
      await Promise.race([closeBefore(deadline, referenceId), late]);
    } finally {
      clearTimeout(timer);
    }
  };

/**
 * Expires the open founding sessions, then looks for a paid one whose
 * webhook has not started the seat yet. In this order: a session paid
 * meanwhile cannot be expired and shows up as complete. Starts no request
 * after the deadline, when the caller has already given up.
 */
const closeBefore = async (deadline: number, referenceId: string) => {
  const inTime = () => {
    const timeout = deadline - Date.now();
    if (timeout <= 0) throw tooSlow();
    return { timeout, maxNetworkRetries: 0 };
  };
  const customers = await getCustomersByReferenceId(referenceId, {
    provider: BillingProvider.STRIPE,
  });
  for (const { externalId } of customers) {
    const sessions = (status: "open" | "complete") =>
      stripe().checkout.sessions.list(
        { customer: externalId, status, limit: 100 },
        inTime(),
      );
    for await (const session of sessions("open")) {
      if (session.metadata?.[FOUNDING_METADATA_KEY]) {
        await stripe()
          .checkout.sessions.expire(session.id, undefined, inTime())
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
        ? (await stripe().subscriptions.retrieve(id, undefined, inTime()))
            .status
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
