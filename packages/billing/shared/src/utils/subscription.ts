import dayjs from "dayjs";

import { ACTIVE_SUBSCRIPTION_STATUSES, PERIOD_BOUND_STORES } from "../config";
import { SubscriptionStatus } from "../types";

export const getBillingPeriod = <
  Subscription extends {
    status: SubscriptionStatus;
    periodStartsAt: Date;
    periodEndsAt: Date;
    trialStartsAt?: Date | null;
    trialEndsAt?: Date | null;
  },
>(
  subscription: Subscription,
) => {
  const now = dayjs();

  const { startsAt, endsAt } =
    subscription.status === SubscriptionStatus.TRIALING
      ? {
          startsAt: subscription.trialStartsAt,
          endsAt: subscription.trialEndsAt,
        }
      : {
          startsAt: subscription.periodStartsAt,
          endsAt: subscription.periodEndsAt,
        };

  const total = dayjs(endsAt).diff(dayjs(startsAt), "millisecond");
  const elapsed = now.diff(dayjs(startsAt), "millisecond");
  const progress = Math.max(
    0,
    Math.min(100, Math.round((elapsed / total) * 100)),
  );

  const daysRemaining = Math.max(0, dayjs(endsAt).diff(now, "day"));

  return {
    startsAt,
    endsAt,
    progress,
    daysRemaining,
    trial: subscription.status === SubscriptionStatus.TRIALING,
  };
};

export const isSubscriptionActive = <
  Subscription extends {
    status: SubscriptionStatus;
    store?: string;
    periodStartsAt?: Date | string;
    periodEndsAt?: Date | string;
  },
>(
  subscription: Subscription,
) => {
  if (!ACTIVE_SUBSCRIPTION_STATUSES.includes(subscription.status)) {
    return false;
  }
  // No provider-side renewal moves these rows out of `active`: the paid
  // period itself is the entitlement, from its start (a renewal paid early
  // starts in the future) to its end.
  if (
    subscription.store &&
    PERIOD_BOUND_STORES.includes(subscription.store) &&
    subscription.periodEndsAt !== undefined
  ) {
    const now = Date.now();
    const hasStarted =
      subscription.periodStartsAt === undefined ||
      new Date(subscription.periodStartsAt).getTime() <= now;
    return hasStarted && new Date(subscription.periodEndsAt).getTime() > now;
  }
  return true;
};

/**
 * Whether the provider may still charge for the subscription, so its
 * workspace or account must not be deleted yet: it is active, or `unpaid`.
 * A refunded Stripe subscription that was not cancelled is `unpaid` (#980).
 */
export const canSubscriptionStillBill = (
  subscription: Parameters<typeof isSubscriptionActive>[0],
) =>
  isSubscriptionActive(subscription) ||
  subscription.status === SubscriptionStatus.UNPAID;
