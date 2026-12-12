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
import { createInvoice } from "./api";
import {
  bindFoundingReservation,
  releaseFoundingReservation,
  reserveFoundingCheckout,
} from "./founding";

import type { CheckoutPayload, GetBillingPortalPayload } from "../../schema";
import type { BillingUser } from "../types";

export const MOYASAR_CURRENCY = "SAR";
/** Moyasar's minimum invoice amount (1.00 SAR). */
const MIN_AMOUNT = 100;
/** An unpaid hosted invoice stops accepting payment after this long. */
export const INVOICE_TTL_MS = 24 * 60 * 60 * 1000;
/**
 * A founding seat reserved by an unpaid checkout is kept this long: past
 * the invoice's expiry, plus margin for a late webhook.
 */
export const FOUNDING_RESERVATION_TTL_MS = INVOICE_TTL_MS + 60 * 60 * 1000;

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
  const attempt = await db.transaction(async (tx) => {
    const isFounding =
      price.foundingAmount !== null &&
      price.foundingAmount >= MIN_AMOUNT &&
      (await reserveFoundingCheckout(
        tx,
        referenceId,
        price.variantId,
        new Date(),
        FOUNDING_RESERVATION_TTL_MS,
      ));
    const [row] = await tx
      .insert(paymentAttempt)
      .values({
        provider: BillingProvider.MOYASAR,
        referenceId,
        variantId: price.variantId,
        amount:
          isFounding && price.foundingAmount !== null
            ? price.foundingAmount
            : price.amount,
        currency: MOYASAR_CURRENCY,
        interval: price.interval,
        founding: isFounding,
      })
      .returning();
    if (row?.founding) await bindFoundingReservation(tx, referenceId, row.id);
    return row;
  });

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
      description: `Wasil ${attempt.variantId}`,
      success_url: redirect.success,
      back_url: redirect.cancel,
      expired_at: new Date(Date.now() + INVOICE_TTL_MS).toISOString(),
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

    await db
      .update(paymentAttempt)
      .set({ providerInvoiceId: invoice.id })
      .where(eq(paymentAttempt.id, attempt.id));

    logger.info(`[moyasar] checkout ${attempt.id} created`);
    return { url: invoice.url };
  } catch (error) {
    await db.transaction(async (tx) => {
      await tx
        .update(paymentAttempt)
        .set({ status: "failed", failureReason: "invoice_create_failed" })
        .where(eq(paymentAttempt.id, attempt.id));
      // No invoice can pay it: its founding reservation is free again.
      await releaseFoundingReservation(tx, attempt.id);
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
