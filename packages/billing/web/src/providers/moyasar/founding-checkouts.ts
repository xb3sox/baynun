import { Currency } from "@workspace/billing";
import { and, eq, inArray, isNotNull, isNull } from "@workspace/db";
import { paymentAttempt } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { quotePlansWith } from "../quote";
import { BillingProvider } from "../types";
import { INVOICE_TTL_MS } from "./checkout";
import { closeInvoice } from "./renewal";

import type { BillingProviderStrategy } from "../types";

export const quotePlans: BillingProviderStrategy["quotePlans"] = (
  referenceId,
) =>
  quotePlansWith(referenceId, {
    invoiceTtlMs: INVOICE_TTL_MS,
    discountsUsedSeat: true,
    currencies: [Currency.SAR],
  });

/** Cancels the invoices of the workspace's unpaid founding checkouts. */
export const closeFoundingCheckouts: BillingProviderStrategy["closeFoundingCheckouts"] =
  async (referenceId) => {
    const open = and(
      eq(paymentAttempt.provider, BillingProvider.MOYASAR),
      eq(paymentAttempt.referenceId, referenceId),
      eq(paymentAttempt.founding, true),
      isNull(paymentAttempt.renewsSubscriptionId),
      isNull(paymentAttempt.expiredAt),
      inArray(paymentAttempt.status, ["pending", "failed", "rejected"]),
    );
    const attempts = await db
      .select({
        id: paymentAttempt.id,
        invoiceId: paymentAttempt.providerInvoiceId,
      })
      .from(paymentAttempt)
      .where(and(open, isNotNull(paymentAttempt.providerInvoiceId)));
    for (const { id, invoiceId } of attempts) {
      if (!invoiceId) continue;
      if (await closeInvoice(invoiceId)) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "billing:error.foundingPaymentInProgress",
        });
      }
      await db
        .update(paymentAttempt)
        .set({
          status: "expired",
          failureReason: "canceled",
          expiredAt: new Date(),
        })
        .where(and(open, eq(paymentAttempt.id, id)));
    }
  };
