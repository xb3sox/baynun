import { headers } from "next/headers";

import { extractClientCountry } from "@workspace/api/lib/client-country";

import { resolvePricingCurrency } from "./plans";

import type { Currency } from "@workspace/billing";

/**
 * The currency this request's prices show in (#902): `?currency=` when the
 * visitor chose one, else by the trusted proxy's country header (SAR in
 * Saudi Arabia, USD elsewhere).
 */
export const getRequestCurrency = async (
  requested?: string | string[] | null,
): Promise<Currency> =>
  resolvePricingCurrency({
    requested,
    country: extractClientCountry(await headers()),
  });
