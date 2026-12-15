import { findVariantById } from "@workspace/billing";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { stripe } from "./sdk";

import type { Stripe } from "stripe";

/** Price metadata key holding our catalog variant id. */
export const VARIANT_METADATA_KEY = "variant_id";

/**
 * Stripe prices carry our catalog variant id (#839) twice:
 * - `lookup_key`: checkout finds the price to sell by it. To change a price
 *   without a deploy, create a new one and transfer the lookup key to it.
 * - `metadata.variant_id`: what a subscription's price maps back to. It
 *   stays on the old price after a lookup key moves, so existing
 *   subscriptions keep their plan.
 */
export const getPriceIdByVariantId = async (variantId: string) => {
  const { data } = await stripe().prices.list({
    lookup_keys: [variantId],
    active: true,
    limit: 1,
  });
  const price = data[0];
  if (!price) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "billing:error.variantNotFound",
    });
  }
  return price.id;
};

/**
 * Our catalog variant id for a Stripe price. Never the raw price id: a
 * variant the catalog does not know would read as the Free plan while the
 * customer is still charged, so an unmapped price throws (the webhook then
 * fails and Stripe retries until the price is fixed).
 */
export const toVariantId = (price: Stripe.Price | null | undefined) => {
  const variantId =
    price?.metadata?.[VARIANT_METADATA_KEY] ?? price?.lookup_key ?? undefined;
  if (!variantId || !findVariantById(variantId)) {
    logger.error(
      `Stripe price ${price?.id ?? "(none)"} maps to no catalog variant: set metadata.${VARIANT_METADATA_KEY}`,
    );
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "billing:error.variantNotFound",
    });
  }
  return variantId;
};
