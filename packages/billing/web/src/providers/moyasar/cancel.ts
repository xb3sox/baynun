import { aliasedTable, and, eq, gt, inArray, isNotNull } from "@workspace/db";
import { paymentAttempt, subscription } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { BillingProvider } from "../types";
import { SETTLED_STATUSES } from "./lifecycle";
import { isAttemptBusy } from "./payment";
import { closeInvoice, expireCanceledRenewal } from "./renewal";

import type { BillingProviderStrategy } from "../types";

const next = aliasedTable(subscription, "next_subscription");

/**
 * Moyasar has no subscriptions (issue #585): the renewal pass skips a period
 * whose store canceled (the `subscription_cancellation` row the API writes),
 * and renews a downgraded one at the cheaper variant. Cancelling also closes
 * a renewal invoice already issued, so it can no longer be paid. There is no
 * pause.
 */
export const cancelSubscription: BillingProviderStrategy["cancelSubscription"] =
  async ({ subscriptionId }) => {
    const open = await db
      .select({
        id: paymentAttempt.id,
        invoiceId: paymentAttempt.providerInvoiceId,
      })
      .from(paymentAttempt)
      .where(
        and(
          eq(paymentAttempt.provider, BillingProvider.MOYASAR),
          eq(paymentAttempt.renewsSubscriptionId, subscriptionId),
          inArray(paymentAttempt.status, ["pending", "failed", "rejected"]),
          isNotNull(paymentAttempt.providerInvoiceId),
        ),
      );

    // At most one renewal per period (unique `renews_subscription_id`).
    // Once an invoice is closed nothing here throws: the cancel already
    // took effect at Moyasar, so the caller must keep its answer.
    let closed = 0;
    for (const renewal of open) {
      let paid: Awaited<ReturnType<typeof closeInvoice>>;
      try {
        paid = await closeInvoice(renewal.invoiceId!);
      } catch (error) {
        logger.error(
          `[moyasar] cancel: renewal invoice ${renewal.id} not closed: ${String(error)}`,
        );
        if (closed) continue;
        throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
          code: "billing:error.subscriptionUpdate",
        });
      }
      // Paid before the cancel: the next period is the store's.
      if (paid) {
        if (closed) continue;
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "billing:error.renewalPaid",
        });
      }
      closed += 1;
      try {
        await expireCanceledRenewal(renewal.id);
      } catch (error) {
        // A webhook or the reconciliation job holds the attempt: its
        // invoice is closed, so that path settles it; the cancel stands.
        if (!isAttemptBusy(error)) {
          logger.error(
            `[moyasar] cancel: closed renewal ${renewal.id} not expired: ${String(error)}`,
          );
        }
      }
    }
    return { url: null };
  };

/** A period renews at another variant only until its renewal is written. */
export const canChangeRenewal: BillingProviderStrategy["canChangeRenewal"] =
  async (subscriptionId, tx) => {
    const [issued] = await (tx ?? db)
      .select({ id: paymentAttempt.id })
      .from(paymentAttempt)
      .where(eq(paymentAttempt.renewsSubscriptionId, subscriptionId))
      .limit(1);
    return !issued;
  };

/**
 * A cancel can no longer stop the renewal once it is paid (a settled
 * renewal, or a later period already granted), and must wait while the
 * renewal pass is issuing its invoice (a row with no invoice id yet, which
 * the cancel could not close). The caller holds the period's row lock, so no
 * new renewal is written meanwhile.
 */
export const checkCancelable: BillingProviderStrategy["checkCancelable"] =
  async (subscriptionId, tx) => {
    const renewals = await tx
      .select({
        status: paymentAttempt.status,
        invoiceId: paymentAttempt.providerInvoiceId,
      })
      .from(paymentAttempt)
      .where(eq(paymentAttempt.renewsSubscriptionId, subscriptionId));
    const [later] = await tx
      .select({ id: next.id })
      .from(next)
      .innerJoin(subscription, eq(subscription.customerId, next.customerId))
      .where(
        and(
          eq(subscription.id, subscriptionId),
          eq(next.store, BillingProvider.MOYASAR),
          inArray(next.status, ["active", "trialing", "past_due"]),
          gt(next.periodEndsAt, subscription.periodEndsAt),
        ),
      )
      .limit(1);
    if (
      later ||
      renewals.some((renewal) =>
        (SETTLED_STATUSES as readonly string[]).includes(renewal.status),
      )
    ) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "billing:error.renewalPaid",
      });
    }
    if (
      renewals.some(
        (renewal) => renewal.status === "pending" && !renewal.invoiceId,
      )
    ) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "billing:error.renewalInProgress",
      });
    }
  };
