import {
  BillingConfigVariant,
  BillingModel,
  BillingType,
  SubscriptionStatus,
  findVariantById,
  isSubscriptionActive,
} from "@workspace/billing";
import {
  getCustomerByExternalId,
  getOrganizationBillableSeatsCount,
  getSubscriptionsByCustomerId,
  upsertOrder,
} from "@workspace/billing/server";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { releaseUnboundReservation } from "../moyasar/founding";
import { priceOf } from "../quote";
import { BillingProvider } from "../types";
import { createOrRetrieveCustomer } from "./customer";
import {
  FOUNDING_METADATA_KEY,
  foundingCouponId,
  isCancelledAndRefunded,
  reserveStripeFounding,
  startStripeFoundingSeat,
} from "./founding";
import { bindStripeFounding } from "./founding-checkouts";
import { toPaymentStatus } from "./mappers/to-billing-status";
import { toCheckoutMode } from "./mappers/to-checkout-mode";
import { getPriceIdByVariantId, toVariantId } from "./price";
import { isEndedByRefund } from "./refund-state";
import { stripe } from "./sdk";
import {
  getPromotionCode,
  subscriptionStatusChangeHandler,
} from "./subscription";

import type { CheckoutPayload } from "../../schema";
import type { BillingUser } from "../types";
import type { Stripe } from "stripe";

const getCheckoutQuantity = async ({
  variant,
  referenceId,
}: {
  variant: BillingConfigVariant;
  referenceId: string;
}) => {
  if (variant.type === BillingType.PER_SEAT) {
    return await getOrganizationBillableSeatsCount(referenceId);
  }
  if (variant.type === BillingType.METERED) {
    return null;
  }
  return 1;
};

const createCheckoutSession = async (
  params: Stripe.Checkout.SessionCreateParams,
) => {
  try {
    return await stripe().checkout.sessions.create(params);
  } catch (e) {
    logger.error(e);
    throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
      code: "billing:error.checkout",
    });
  }
};

const expireOpenSubscriptionCheckouts = async (customerId: string) => {
  for await (const session of stripe().checkout.sessions.list({
    customer: customerId,
    status: "open",
    limit: 100,
  })) {
    if (session.mode === "subscription") {
      await stripe().checkout.sessions.expire(session.id);
    }
  }
};

/** Never charge a price the customer was not shown (#1033). */
const refuseChangedPrice = (): never => {
  throw new HttpException(HttpStatusCode.CONFLICT, {
    code: "billing:error.priceChanged",
  });
};

/**
 * Closes a session whose link was never given out, then frees the seat
 * reserved for it (`foundingFor`). If Stripe does not confirm the close, the
 * session may still be payable, so the seat stays: the next checkout closes
 * it first, or the reservation runs out after it.
 */
const closeRefusedSession = async (
  sessionId: string,
  foundingFor: string | null,
) => {
  try {
    await stripe().checkout.sessions.expire(sessionId, undefined, {
      timeout: 5_000,
    });
  } catch (e) {
    logger.error(`[stripe] refused checkout ${sessionId} not closed`, e);
    return;
  }
  if (foundingFor) {
    await db.transaction((tx) => releaseUnboundReservation(tx, foundingFor));
  }
};

const getCheckoutSession = async (sessionId: string) => {
  try {
    return await stripe().checkout.sessions.retrieve(sessionId, {
      expand: ["line_items"],
    });
  } catch (e) {
    logger.error(e);
    throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
      code: "billing:error.checkoutRetrieve",
    });
  }
};

/** A paid Founding-50 checkout (#942) starts the workspace's seat. */
const startFoundingIfPaid = async (
  session: Stripe.Checkout.Session,
  customerId: string,
) => {
  const variantId = session.metadata?.[FOUNDING_METADATA_KEY];
  if (!variantId || session.payment_status === "unpaid") return;
  const customer = await getCustomerByExternalId(customerId);
  if (!customer) return;
  const subscriptionId = session.subscription as string | null;
  // A late or repeated event must not take back a released seat (#984).
  if (
    subscriptionId &&
    (await isCancelledAndRefunded(
      await stripe().subscriptions.retrieve(subscriptionId),
    ))
  ) {
    return;
  }
  await startStripeFoundingSeat({
    referenceId: customer.referenceId,
    sessionId: session.id,
    subscriptionId,
    variantId,
    paidAt: new Date(),
  });
};

export const checkoutStatusChangeHandler = async (
  session: Stripe.Checkout.Session,
) => {
  const customerId = session.customer as string | null;

  if (!customerId) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "billing:error.customerNotFound",
    });
  }

  if (session.mode === "subscription") {
    await subscriptionStatusChangeHandler({
      id: session.subscription as string,
      customerId,
    });
    await startFoundingIfPaid(session, customerId);
    return;
  }

  const customer = await getCustomerByExternalId(customerId);

  if (!customer) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "billing:error.customerNotFound",
    });
  }

  const checkoutSession = await getCheckoutSession(session.id);
  const variantId = toVariantId(checkoutSession.line_items?.data[0]?.price);

  if (!variantId) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "billing:error.variantNotFound",
    });
  }

  const status = toPaymentStatus(checkoutSession.payment_status);

  await upsertOrder({
    customerId: customer.id,
    externalId: checkoutSession.id,
    status,
    variantId,
    store: BillingProvider.STRIPE,
  });

  logger.info(
    `✅ Checkout ${checkoutSession.id} status changed for customer ${customer.id} to ${status}`,
  );
};

export const checkout = async ({
  user,
  referenceId,
  variant: { id },
  shownTotal,
  discount,
  redirect,
}: CheckoutPayload & { user: BillingUser }) => {
  try {
    const variant = findVariantById(id);

    if (!variant) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "billing:error.variantNotFound",
      });
    }

    const { customer, stripeCustomer } = await createOrRetrieveCustomer({
      referenceId,
      email: user.email,
    });

    // A Stripe subscription renews by itself: a second one beside a live
    // period would bill twice (#839). Plan changes go through the portal.
    if (variant.model === BillingModel.RECURRING && customer) {
      const subscriptions = await getSubscriptionsByCustomerId(customer.id);
      if (subscriptions.some((s) => isSubscriptionActive(s))) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "billing:error.subscriptionAlreadyActive",
        });
      }
      // Refunded, but Stripe would still renew it (#980).
      for (const s of subscriptions) {
        if (
          s.status === SubscriptionStatus.UNPAID &&
          (await isEndedByRefund(db, s.id))
        ) {
          throw new HttpException(HttpStatusCode.CONFLICT, {
            code: "billing:error.refundedSubscriptionRenews",
          });
        }
      }
    }

    // Each open checkout stays payable, so two tabs could start two renewing
    // subscriptions: expire the unpaid ones before opening a new one (#846).
    if (variant.model === BillingModel.RECURRING) {
      await expireOpenSubscriptionCheckouts(stripeCustomer.id);
    }

    const price = await getPriceIdByVariantId(variant.id);
    const code = discount?.code ? await getPromotionCode(discount.code) : null;
    const quantity = await getCheckoutQuantity({ variant, referenceId });

    // Founding-50 (#942): the same seats as SAR; an eligible checkout gets
    // the founding coupon instead of a typed code (one discount, as on SAR)
    // and stays payable only while its reservation holds the seat.
    const checkPrice = (isFounding: boolean) => {
      if (
        shownTotal !== undefined &&
        (!("cost" in variant) ||
          priceOf(variant.cost, variant.currency, isFounding).total !==
            shownTotal)
      ) {
        refuseChangedPrice();
      }
    };
    const hasFounding =
      variant.model === BillingModel.RECURRING && "interval" in variant;
    if (!hasFounding) checkPrice(false);
    const founding = hasFounding
      ? await reserveStripeFounding(
          referenceId,
          variant.id,
          variant.interval,
          new Date(),
          checkPrice,
        )
      : null;
    const discounts = founding
      ? [{ coupon: foundingCouponId(founding.planId) }]
      : code
        ? [{ promotion_code: code.id }]
        : null;

    const session = await createCheckoutSession({
      mode: toCheckoutMode(variant.model),
      billing_address_collection: "required",
      customer: stripeCustomer.id,
      customer_update: {
        address: "auto",
      },
      line_items: [
        {
          price,
          ...(quantity ? { quantity } : {}),
        },
      ],
      success_url: redirect.success,
      cancel_url: redirect.cancel,
      ...(("trialDays" in variant && variant.trialDays) || founding
        ? {
            subscription_data: {
              ...("trialDays" in variant &&
                variant.trialDays && {
                  trial_period_days: variant.trialDays,
                }),
              // Marks a founding subscription's invoices for the true-up.
              ...(founding && {
                metadata: { [FOUNDING_METADATA_KEY]: variant.id },
              }),
            },
          }
        : {}),
      ...(discounts && { discounts }),
      // The total compared below is final: an account default would add tax
      // only once the customer gave an address.
      ...(shownTotal !== undefined && { automatic_tax: { enabled: false } }),
      ...(founding && {
        expires_at: Math.ceil(founding.expiresAt.getTime() / 1000),
        metadata: { [FOUNDING_METADATA_KEY]: variant.id },
      }),
    });

    if (shownTotal !== undefined && session.amount_total !== shownTotal) {
      logger.error(
        `[stripe] price ${variant.id} charges ${session.amount_total}, not the ${shownTotal} shown; checkout refused`,
      );
      await closeRefusedSession(session.id, founding ? referenceId : null);
      // Our price is right and Stripe's is not: trying again cannot help.
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "billing:error.paymentUnavailable",
      });
    }
    if (founding && !(await bindStripeFounding(referenceId, session.id))) {
      await stripe().checkout.sessions.expire(session.id);
      refuseChangedPrice();
    }

    return { url: session.url };
  } catch (e) {
    logger.error(e);
    // Our own refusals (unknown variant, live subscription) keep their status.
    if (e instanceof HttpException) throw e;
    throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR);
  }
};
