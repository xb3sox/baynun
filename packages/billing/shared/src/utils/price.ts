import { FOUNDING_OFFER, VAT_RATE_BASIS_POINTS } from "../config";

export const formatPrice = (
  price: { amount: number; currency?: string },
  lang?: string,
) => {
  return new Intl.NumberFormat(lang, {
    numberingSystem: "latn",
    style: "currency",
    currency: price.currency,
    // Whole amounts bare ($39); others to the cent ($19.50, not $19.5).
    minimumFractionDigits: price.amount % 100 === 0 ? 0 : 2,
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

/**
 * A pre-VAT plan price (halalas) with the Founding-50 discount, rounded half
 * up to the halala (#590). The same percentage applies to a month or a year,
 * so a founding annual price stays 10 x the founding monthly one.
 */
export const foundingPrice = (
  netHalalas: number,
  percentOff: number = FOUNDING_OFFER.percentOff,
) => {
  if (!Number.isSafeInteger(netHalalas) || netHalalas < 0) {
    throw new RangeError("price must be a non-negative integer of halalas");
  }
  return Math.floor((netHalalas * (100 - percentOff) + 50) / 100);
};
