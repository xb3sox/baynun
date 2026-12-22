import dayjs from "dayjs";

import { SubscriptionStatus } from "@workspace/billing";
import {
  getCustomerByExternalId,
  upsertSubscription,
} from "@workspace/billing/server";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { BillingProvider } from "../types";
import { toSubscriptionStatus } from "./mappers/to-billing-status";
import { toVariantId } from "./price";
import {
  findEndingRefund,
  hasRefunds,
  lastWrittenAt,
  linkEndingRefunds,
  lockCustomer,
} from "./refund-state";
import { stripe } from "./sdk";

import type { BillingTx } from "../types";
import type { Stripe } from "stripe";

const getSubscription = async (subscriptionId: string) => {
  return stripe().subscriptions.retrieve(subscriptionId);
};

const getPeriodStartsAt = (subscription: Stripe.Subscription) => {
  // for retro-compatibility, we need to check if the subscription has a period

  // if it does, we use the period start, otherwise we use the subscription start
  // (Stripe 17 and below)
  if ("current_period_start" in subscription) {
    return dayjs.unix(subscription.current_period_start as number).toDate();
  }

  // if it doesn't, we use the subscription item start (Stripe 18+)
  return dayjs.unix(subscription.items.data[0]!.current_period_start).toDate();
};

const getPeriodEndsAt = (subscription: Stripe.Subscription) => {
  // for retro-compatibility, we need to check if the subscription has a period

  // if it does, we use the period end, otherwise we use the subscription end
  // (Stripe 17 and below)
  if ("current_period_end" in subscription) {
    return dayjs.unix(subscription.current_period_end as number).toDate();
  }

  // if it doesn't, we use the subscription item end (Stripe 18+)
  return dayjs.unix(subscription.items.data[0]!.current_period_end).toDate();
};

export const getPromotionCode = async (code: string) => {
  try {
    const { data } = await stripe().promotionCodes.list({
      code,
    });

    return data[0];
  } catch (e) {
    logger.error(e);
    throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
      code: "billing:error.promotionCodeRetrieve",
    });
  }
};

/** What a sync wrote: the variant, and the refunded invoices that ended it. */
export interface SyncedPeriod {
  variantId: string;
  endedByInvoiceIds: string[];
}

/** Writes one refunded payment, in the transaction of the sync. */
type RefundWriter = (tx: BillingTx, period: SyncedPeriod) => Promise<void>;

const MAX_SYNC_ATTEMPTS = 5;

/** Whether Stripe bills the subscription again after its current period. */
const willRenew = (subscription: Stripe.Subscription, periodEndsAt: Date) =>
  subscription.status !== "canceled" &&
  subscription.status !== "incomplete_expired" &&
  !subscription.cancel_at_period_end &&
  (!subscription.cancel_at ||
    dayjs.unix(subscription.cancel_at).toDate() > periodEndsAt);

/**
 * Copies a subscription from Stripe. When a refund ended its paid period
 * (#980), the row ends at the refund: `unpaid` while Stripe would still
 * renew it, `canceled` otherwise.
 *
 * Stripe is read before the row lock, so another event may write in between
 * and this read may be the older one. A row written since then means: read
 * again. Every write is thus based on a read made after the previous write.
 */
export const subscriptionStatusChangeHandler = async ({
  id,
  customerId,
  readRefund,
}: {
  id: string;
  customerId: string;
  /** Reads a refunded payment from Stripe, to record it with the sync. */
  readRefund?: () => Promise<RefundWriter>;
}) => {
  const customer = await getCustomerByExternalId(customerId);

  if (!customer) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "billing:error.customerNotFound",
    });
  }

  for (let attempt = 1; attempt <= MAX_SYNC_ATTEMPTS; attempt++) {
    const writtenAt = await lastWrittenAt(db, id);
    const subscription = await getSubscription(id);

    const variantId = toVariantId(subscription.items.data[0]?.price);

    if (!variantId) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "billing:error.variantNotFound",
      });
    }

    const periodStartsAt = getPeriodStartsAt(subscription);
    const periodEndsAt = getPeriodEndsAt(subscription);
    const writeRefund = await readRefund?.();
    const ended =
      writeRefund || (await hasRefunds(db, customer.referenceId))
        ? await findEndingRefund(id, periodStartsAt)
        : null;
    const status = !ended
      ? toSubscriptionStatus(subscription.status)
      : willRenew(subscription, periodEndsAt)
        ? SubscriptionStatus.UNPAID
        : SubscriptionStatus.CANCELED;

    const isWritten = await db.transaction(async (tx) => {
      await lockCustomer(tx, customer.id);
      if ((await lastWrittenAt(tx, id)) !== writtenAt) return false;

      const [row] = await upsertSubscription(
        {
          customerId: customer.id,
          externalId: id,
          status,
          store: BillingProvider.STRIPE,
          variantId,
          periodStartsAt: ended?.periodStartsAt ?? periodStartsAt,
          periodEndsAt: ended?.periodEndsAt ?? periodEndsAt,
          trialStartsAt: subscription.trial_start
            ? dayjs.unix(subscription.trial_start).toDate()
            : null,
          trialEndsAt: subscription.trial_end
            ? dayjs.unix(subscription.trial_end).toDate()
            : null,
          // Always moves on: concurrent syncs tell a write by it.
          updatedAt: new Date(Math.max(Date.now(), writtenAt + 1)),
        },
        tx,
      );
      if (!row) throw new Error(`subscription ${id} write failed`);

      const endedByInvoiceIds = ended?.invoiceIds ?? [];
      await writeRefund?.(tx, { variantId, endedByInvoiceIds });
      await linkEndingRefunds(tx, row.id, endedByInvoiceIds);
      return true;
    });

    if (isWritten) {
      logger.info(
        `✅ Subscription ${id} status changed for customer ${customer.id} to ${status}`,
      );
      return;
    }
  }
  // The webhook answers 500 and Stripe delivers the event again.
  throw new Error(`subscription ${id} kept changing while it was synced`);
};

export const updateSubscription = async (
  id: string,
  data: Partial<{
    quantity: number;
  }>,
) => {
  const subscription = await getSubscription(id);

  if (!subscription) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "billing:error.subscriptionNotFound",
    });
  }

  await stripe().subscriptions.update(id, {
    items: [
      {
        id: subscription.items.data[0]?.id,
        quantity: data.quantity,
      },
    ],
  });
};
