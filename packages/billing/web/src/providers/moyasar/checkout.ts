import {
  BillingModel,
  BillingType,
  addVat,
  findTopUpPackById,
  findVariantById,
} from "@workspace/billing";
import { eq } from "@workspace/db";
import { paymentAttempt } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { BillingProvider } from "../types";
import { createInvoice } from "./api";

import type { CheckoutPayload, GetBillingPortalPayload } from "../../schema";
import type { BillingUser } from "../types";

export const MOYASAR_CURRENCY = "SAR";
/** Moyasar's minimum invoice amount (1.00 SAR). */
const MIN_AMOUNT = 100;
/** An unpaid hosted invoice stops accepting payment after this long. */
export const INVOICE_TTL_MS = 24 * 60 * 60 * 1000;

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
    return { variantId: pack.id, amount: pack.cost, interval: null };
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
  return {
    variantId: variant.id,
    amount: addVat(variant.cost),
    interval:
      variant.model === BillingModel.RECURRING ? variant.interval : null,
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

  const [attempt] = await db
    .insert(paymentAttempt)
    .values({
      provider: BillingProvider.MOYASAR,
      referenceId,
      variantId: price.variantId,
      amount: price.amount,
      currency: MOYASAR_CURRENCY,
      interval: price.interval,
    })
    .returning();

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
    await db
      .update(paymentAttempt)
      .set({ status: "failed", failureReason: "invoice_create_failed" })
      .where(eq(paymentAttempt.id, attempt.id));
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
