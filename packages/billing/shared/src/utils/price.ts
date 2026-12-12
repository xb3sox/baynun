import { VAT_RATE_BASIS_POINTS } from "../config";

export const formatPrice = (
  price: { amount: number; currency?: string },
  lang?: string,
) => {
  return new Intl.NumberFormat(lang, {
    style: "currency",
    currency: price.currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(price.amount / 100);
};

/**
 * A pre-VAT price (halalas) plus VAT, rounded half up to the halala: the
 * amount the customer is charged. Integer-only.
 */
export const addVat = (
  netHalalas: number,
  rateBasisPoints: number = VAT_RATE_BASIS_POINTS,
) => {
  if (!Number.isSafeInteger(netHalalas) || netHalalas < 0) {
    throw new RangeError("price must be a non-negative integer of halalas");
  }
  return (
    netHalalas + Math.floor((netHalalas * rateBasisPoints + 5_000) / 10_000)
  );
};
