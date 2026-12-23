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
import { releaseRefundedStripeSeat } from "./founding";
import { toSubscriptionStatus } from "./mappers/to-billing-status";
import { toVariantId } from "./price";
import {
  findEndingRefund,
  findStoredRow,
  hasRefunds,
  hasSameLinks,
  linkEndingRefunds,
  lockCustomer,
} from "./refund-state";
import { stripe } from "./sdk";

import type { BillingTx } from "../types";
import type { SelectSubscription } from "@workspace/db/schema";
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

/** One refunded payment as read from Stripe, for the sync's transaction. */
interface RefundRecord {
  isRecorded: (tx: BillingTx) => Promise<boolean>;
  write: (tx: BillingTx, period: SyncedPeriod) => Promise<void>;
}

const MAX_SYNC_ATTEMPTS = 5;

/** Whether Stripe bills the subscription again after its current period. */
const willRenew = (subscription: Stripe.Subscription, periodEndsAt: Date) =>
  subscription.status !== "canceled" &&
  subscription.status !== "incomplete_expired" &&
  !subscription.cancel_at_period_end &&
  (!subscription.cancel_at ||
    dayjs.unix(subscription.cancel_at).toDate() > periodEndsAt);

const toTime = (date?: Date | null) => date?.getTime() ?? 0;

type SyncedValues = Pick<
  SelectSubscription,
  | "status"
  | "variantId"
  | "periodStartsAt"
  | "periodEndsAt"
  | "trialStartsAt"
  | "trialEndsAt"
>;

const hasSameValues = (a: SyncedValues, b: SyncedValues) =>
  a.status === b.status &&
  a.variantId === b.variantId &&
  toTime(a.periodStartsAt) === toTime(b.periodStartsAt) &&
  toTime(a.periodEndsAt) === toTime(b.periodEndsAt) &&
  toTime(a.trialStartsAt) === toTime(b.trialStartsAt) &&
  toTime(a.trialEndsAt) === toTime(b.trialEndsAt);

/**
 * Copies a subscription from Stripe. When a refund ended its paid period
 * (#980), the row ends at the refund: `unpaid` while Stripe would still
 * renew it, `canceled` otherwise.
 *
 * Stripe is read before the row lock, so another event may write in between
 * and this read may be the older one. A row written since then means: read
 * again, unless this read found the same: simultaneous events would keep
 * sending each other back. Every change is thus based on a read made after
 * the previous write.
 */
export const subscriptionStatusChangeHandler = async ({
  id,
  customerId,
  readRefund,
}: {
  id: string;
  customerId: string;
  /** Reads a refunded payment from Stripe, to record it with the sync. */
  readRefund?: () => Promise<RefundRecord>;
}) => {
  const customer = await getCustomerByExternalId(customerId);

  if (!customer) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "billing:error.customerNotFound",
    });
  }

  for (let attempt = 1; attempt <= MAX_SYNC_ATTEMPTS; attempt++) {
    const writtenAt = toTime((await findStoredRow(db, id))?.updatedAt);
    const subscription = await getSubscription(id);

    const variantId = toVariantId(subscription.items.data[0]?.price);

    if (!variantId) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "billing:error.variantNotFound",
      });
    }

    const periodStartsAt = getPeriodStartsAt(subscription);
    const periodEndsAt = getPeriodEndsAt(subscription);
    const refund = await readRefund?.();
    const ended =
      refund || (await hasRefunds(db, customer.referenceId))
        ? await findEndingRefund(id, periodStartsAt)
        : null;
    const status = !ended
      ? toSubscriptionStatus(subscription.status)
      : willRenew(subscription, periodEndsAt)
        ? SubscriptionStatus.UNPAID
        : SubscriptionStatus.CANCELED;

    const isSynced = await db.transaction(async (tx) => {
      await lockCustomer(tx, customer.id);
      const stored = await findStoredRow(tx, id);
      const values = {
        status,
        variantId,
        periodStartsAt: ended?.periodStartsAt ?? periodStartsAt,
        periodEndsAt: ended?.periodEndsAt ?? periodEndsAt,
        trialStartsAt: subscription.trial_start
          ? dayjs.unix(subscription.trial_start).toDate()
          : null,
        trialEndsAt: subscription.trial_end
          ? dayjs.unix(subscription.trial_end).toDate()
          : null,
      };
      const endedByInvoiceIds = ended?.invoiceIds ?? [];
      const storedAt = toTime(stored?.updatedAt);
      if (storedAt !== writtenAt) {
        const isSame =
          !!stored &&
          hasSameValues(stored, values) &&
          (await hasSameLinks(tx, stored.id, endedByInvoiceIds)) &&
          (!refund || (await refund.isRecorded(tx)));
        if (!isSame) return false;
      }

      const [row] = await upsertSubscription(
        {
          ...values,
          customerId: customer.id,
          externalId: id,
          store: BillingProvider.STRIPE,
          // Moves on even when no value changed: a concurrent sync with an
          // older read must see that this one came after it.
          updatedAt: new Date(Math.max(Date.now(), storedAt + 1)),
        },
        tx,
      );
      if (!row) throw new Error(`subscription ${id} write failed`);

      await refund?.write(tx, { variantId, endedByInvoiceIds });
      await linkEndingRefunds(tx, row.id, endedByInvoiceIds);
      return true;
    });

    if (isSynced) {
      if (ended) await releaseRefundedStripeSeat(subscription);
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
