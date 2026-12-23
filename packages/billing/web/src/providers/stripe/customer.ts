import {
  upsertCustomer,
  updateCustomer,
  getCustomersByReferenceId,
  getSubscriptionsByCustomerId,
} from "@workspace/billing/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { GetBillingPortalPayload } from "../../schema";
import { BillingProvider, BillingUser } from "../types";
import { stripe } from "./sdk";

import type { Stripe } from "stripe";

const getStripeCustomerById = async (id: string) => {
  return stripe().customers.retrieve(id);
};

const createStripeCustomer = async (referenceId: string, email: string) => {
  const customerData = { metadata: { referenceId }, email };
  const newCustomer = await stripe().customers.create(customerData);

  return newCustomer;
};

export const createOrRetrieveCustomer = async ({
  referenceId,
  email,
}: {
  referenceId: string;
  email: string;
}) => {
  const [existingCustomer] = await getCustomersByReferenceId(referenceId, {
    provider: BillingProvider.STRIPE,
  });

  const stripeCustomer = existingCustomer?.externalId
    ? await getStripeCustomerById(existingCustomer.externalId)
    : null;

  const stripeCustomerToProcess =
    stripeCustomer ?? (await createStripeCustomer(referenceId, email));

  if (existingCustomer) {
    if (existingCustomer.externalId !== stripeCustomerToProcess.id) {
      await updateCustomer(existingCustomer.id, {
        externalId: stripeCustomerToProcess.id,
      });
      logger.warn(
        `Customer ${existingCustomer.id} had a different externalId. Updated to ${stripeCustomerToProcess.id}.`,
      );
    }

    return {
      customer: existingCustomer,
      stripeCustomer: stripeCustomerToProcess,
    };
  }

  const [newCustomer] = await upsertCustomer({
    referenceId,
    externalId: stripeCustomerToProcess.id,
    provider: BillingProvider.STRIPE,
  });

  return {
    customer: newCustomer,
    stripeCustomer: stripeCustomerToProcess,
  };
};

export const createBillingPortalSession = async (
  params: Stripe.BillingPortal.SessionCreateParams,
) => {
  try {
    return await stripe().billingPortal.sessions.create(params);
  } catch (e) {
    logger.error(e);
    throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
      code: "billing:error.portal",
    });
  }
};

/**
 * The portal's cancel page for one of the customer's subscriptions, or
 * nothing when it has ended or is already set to cancel. Elsewhere in the
 * portal a past due or unpaid subscription can only be paid, not cancelled:
 * https://docs.stripe.com/customer-management#limitations
 */
const getCancelFlow = async (
  customerId: string,
  subscriptionId: string,
  redirectUrl: string,
): Promise<Stripe.BillingPortal.SessionCreateParams.FlowData | undefined> => {
  const row = (await getSubscriptionsByCustomerId(customerId)).find(
    ({ id, store }) =>
      id === subscriptionId && store === BillingProvider.STRIPE,
  );
  if (!row) return undefined;
  const subscription = await stripe().subscriptions.retrieve(row.externalId);
  if (
    subscription.status === "canceled" ||
    subscription.status === "incomplete_expired" ||
    subscription.cancel_at_period_end ||
    subscription.cancel_at
  ) {
    return undefined;
  }
  return {
    type: "subscription_cancel",
    subscription_cancel: { subscription: row.externalId },
    after_completion: {
      type: "redirect",
      redirect: { return_url: redirectUrl },
    },
  };
};

export const getBillingPortal = async ({
  redirectUrl,
  referenceId,
  cancelSubscriptionId,
  user,
}: GetBillingPortalPayload & { user: BillingUser }) => {
  try {
    const { customer, stripeCustomer } = await createOrRetrieveCustomer({
      referenceId,
      email: user.email,
    });

    const flow =
      customer && cancelSubscriptionId
        ? await getCancelFlow(customer.id, cancelSubscriptionId, redirectUrl)
        : undefined;

    const { url } = await createBillingPortalSession({
      customer: stripeCustomer.id,
      return_url: redirectUrl,
      ...(flow && { flow_data: flow }),
    });

    return { url };
  } catch (e) {
    logger.error(e);
    throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR);
  }
};
