import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { checkoutStatusChangeHandler } from "../checkout";
import { env } from "../env";
import { trueUpFoundingInvoice } from "../founding";
import { invoicePaidHandler, refundStatusChangeHandler } from "../refund";
import { subscriptionStatusChangeHandler } from "../subscription";
import { STRIPE_SIGNATURE_HEADER } from "./constants";
import { constructEvent } from "./event";

import type { WebhookCallbacks } from "../../types";
import type { Stripe } from "stripe";

export const webhookHandler = async (
  req: Request,
  callbacks?: WebhookCallbacks,
): Promise<Response> => {
  const body = await req.text();
  const sig = req.headers.get(STRIPE_SIGNATURE_HEADER);

  if (!sig) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "billing:error.webhook.signatureNotFound",
    });
  }

  let event: Stripe.Event;
  try {
    event = constructEvent({
      payload: body,
      sig,
      secret: env.STRIPE_WEBHOOK_SECRET,
    });
  } catch {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "billing:error.webhook.signatureInvalid",
    });
  }

  logger.info(`🔔  Webhook received: ${event.type}`);
  await callbacks?.onEvent?.(event);

  switch (event.type) {
    case "customer.subscription.created":
      await callbacks?.onSubscriptionCreated?.(event.data.object.id);
      await subscriptionStatusChangeHandler({
        id: event.data.object.id,
        customerId: event.data.object.customer as string,
      });
      break;
    case "customer.subscription.updated":
      await callbacks?.onSubscriptionUpdated?.(event.data.object.id);
      await subscriptionStatusChangeHandler({
        id: event.data.object.id,
        customerId: event.data.object.customer as string,
      });
      break;
    case "customer.subscription.deleted":
      await callbacks?.onSubscriptionDeleted?.(event.data.object.id);
      await subscriptionStatusChangeHandler({
        id: event.data.object.id,
        customerId: event.data.object.customer as string,
      });
      break;
    case "checkout.session.completed":
      await callbacks?.onCheckoutSessionCompleted?.(event.data.object.id);
      await checkoutStatusChangeHandler(event.data.object);
      break;

    // A delayed payment (e.g. ACH) settles after the session completed
    // unpaid; it starts the Founding-50 seat then (#942).
    case "checkout.session.async_payment_succeeded":
      await checkoutStatusChangeHandler(event.data.object);
      break;

    // A paid founding invoice reaching past the 24-month window (#942).
    case "invoice.paid":
      await trueUpFoundingInvoice(event.data.object);
      await invoicePaidHandler(event.data.object);
      break;

    // `created` covers card refunds, `updated` one that was pending, `failed`
    // one that failed or was cancelled, even after it succeeded (#980).
    case "refund.created":
    case "refund.updated":
    case "refund.failed":
      await refundStatusChangeHandler(
        event.data.object,
        callbacks?.onPaymentEvent,
      );
      break;
  }

  return new Response(JSON.stringify({ received: true }), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
    },
  });
};
