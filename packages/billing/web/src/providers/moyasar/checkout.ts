import {
  BillingModel,
  BillingType,
  addVat,
  findTopUpPackById,
  findVariantById,
  foundingPrice,
} from "@workspace/billing";
import { eq } from "@workspace/db";
import { paymentAttempt } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { BillingProvider } from "../types";
import { cancelInvoice, createInvoice } from "./api";
import {
  RESERVATION_TTL_MS,
  bindFoundingReservation,
  holdFoundingSeat,
  releaseFoundingReservation,
  reserveFoundingCheckout,
} from "./founding";
import { addInterval } from "./payment";

import type { CheckoutPayload, GetBillingPortalPayload } from "../../schema";
import type { BillingUser } from "../types";

export const MOYASAR_CURRENCY = "SAR";
/** Moyasar's minimum invoice amount (1.00 SAR). */
const MIN_AMOUNT = 100;
/** An unpaid hosted invoice stops accepting payment after this long. */
export const INVOICE_TTL_MS = RESERVATION_TTL_MS;

/**
 * The price comes from the server-side plan config only, before VAT; the
 * charge is that price plus VAT. Moyasar charges one flat SAR amount per period, so per-seat, metered and non-SAR variants are
 * not purchasable through it.
 */
export const resolvePrice = (variantId: string) => {
  // A top-up pack (#412) is a one-off purchase priced in the billing config.
  const pack = findTopUpPackById(variantId);
  if (pack) {
    if (
      pack.currency.toUpperCase() !== MOYASAR_CURRENCY ||
      pack.cost < MIN_AMOUNT
    ) {
      throw new HttpException(HttpStatusCode.BAD_REQUEST, {
        code: "billing:error.priceNotFound",
      });
    }
    return {
      variantId: pack.id,
      amount: pack.cost,
      foundingAmount: null,
      interval: null,
    };
  }
  const variant = findVariantById(variantId);
  if (!variant) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "billing:error.variantNotFound",
    });
  }
  if (
    variant.custom ||
    variant.type !== BillingType.FLAT ||
    variant.currency.toUpperCase() !== MOYASAR_CURRENCY ||
    !Number.isInteger(variant.cost) ||
    variant.cost < MIN_AMOUNT
  ) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "billing:error.priceNotFound",
    });
  }
  const isRecurring = variant.model === BillingModel.RECURRING;
  return {
    variantId: variant.id,
    amount: addVat(variant.cost),
    /** The Founding-50 charge of a plan period (#689), VAT included. */
    foundingAmount: isRecurring ? addVat(foundingPrice(variant.cost)) : null,
    interval: isRecurring ? variant.interval : null,
  };
};

export const checkout = async ({
  referenceId,
  variant: { id },
  shownTotal,
  discount,
  redirect,
}: CheckoutPayload & { user: BillingUser }) => {
  if (discount?.code) {
    // No provider-side promotion codes; never charge a price the UI did not show.
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "billing:error.promotionCodeRetrieve",
    });
  }

  const price = resolvePrice(id);

  // The Founding-50 price (#689) when the workspace holds or reserves a
  // seat for this plan; the seat and the attempt are written together.
  const now = new Date();
  const written = await db.transaction(async (tx) => {
    const quote =
      price.foundingAmount !== null &&
      price.foundingAmount >= MIN_AMOUNT &&
      price.interval
        ? await reserveFoundingCheckout(tx, referenceId, price.variantId, {
            now,
            periodEndsAt: addInterval(now, price.interval),
            invoiceTtlMs: INVOICE_TTL_MS,
          })
        : null;
    const isFounding = !!quote?.isFounding && price.foundingAmount !== null;
    const amount =
      isFounding && price.foundingAmount !== null
        ? price.foundingAmount
        : price.amount;
    // Never charge a price the customer was not shown (#1033).
    if (shownTotal !== undefined && shownTotal !== amount) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "billing:error.priceChanged",
      });
    }
    const [row] = await tx
      .insert(paymentAttempt)
      .values({
        provider: BillingProvider.MOYASAR,
        referenceId,
        variantId: price.variantId,
        amount,
        currency: MOYASAR_CURRENCY,
        interval: price.interval,
        founding: isFounding,
      })
      .returning();
    if (row?.founding) await bindFoundingReservation(tx, referenceId, row.id);
    return row ? { row, payableUntil: quote?.payableUntil ?? null } : null;
  });
  const attempt = written?.row;

  if (!attempt) {
    throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
      code: "billing:error.checkout",
    });
  }

  try {
    // No `callback_url`: its POST is unsigned. The dashboard webhook (with
    // `secret_token`) is the only notification we accept.
    const invoice = await createInvoice({
      amount: attempt.amount,
      currency: attempt.currency,
      description: `Baynun ${attempt.variantId}`,
      success_url: redirect.success,
      back_url: redirect.cancel,
      // A founding reservation is never extended: its invoice stops when
      // the reservation's first invoice would have.
      expired_at: (
        written?.payableUntil ?? new Date(Date.now() + INVOICE_TTL_MS)
      ).toISOString(),
      metadata: {
        attemptId: attempt.id,
        referenceId: attempt.referenceId,
        variantId: attempt.variantId,
      },
    });

    if (
      !invoice.url ||
      invoice.amount !== attempt.amount ||
      invoice.currency?.toUpperCase() !== attempt.currency
    ) {
      throw new Error("invoice does not match the requested checkout");
    }

    const hasSeat = await db.transaction(async (tx) => {
      // Waits for a seat being taken back (#1033), then finds it gone.
      const held =
        !attempt.founding || (await holdFoundingSeat(tx, referenceId)) !== null;
      await tx
        .update(paymentAttempt)
        .set({ providerInvoiceId: invoice.id })
        .where(eq(paymentAttempt.id, attempt.id));
      return held;
    });
    if (!hasSeat) {
      await cancelInvoice(invoice.id);
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "billing:error.priceChanged",
      });
    }

    logger.info(`[moyasar] checkout ${attempt.id} created`);
    return { url: invoice.url };
  } catch (error) {
    await db.transaction(async (tx) => {
      await tx
        .update(paymentAttempt)
        .set({ status: "failed", failureReason: "invoice_create_failed" })
        .where(eq(paymentAttempt.id, attempt.id));
      // No invoice can pay it: its founding reservation moves to another
      // payable checkout of the workspace, or is free again.
      await releaseFoundingReservation(tx, attempt, INVOICE_TTL_MS);
    });
    if (error instanceof HttpException) throw error;
    logger.error(`[moyasar] checkout ${attempt.id} failed: ${String(error)}`);
    throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
      code: "billing:error.checkout",
    });
  }
};

/**
 * Moyasar has no hosted customer portal. Returning no URL lets the UI keep the
 * user in the app's own billing settings instead of opening a fake link.
 */
export const getBillingPortal = (
  _input: GetBillingPortalPayload & { user: BillingUser },
): Promise<{ url: string | null }> => Promise.resolve({ url: null });
