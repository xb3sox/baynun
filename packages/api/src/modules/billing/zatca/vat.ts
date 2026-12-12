import { VAT_RATE_BASIS_POINTS } from "@workspace/billing";

/**
 * Standard KSA VAT rate, 15% since 1 July 2020 (Royal Order A/638):
 * https://zatca.gov.sa/en/RulesRegulations/VAT/Pages/About-Vat.aspx
 * Held in basis points so all math stays in integers. One constant with the
 * checkout's `addVat`, so the charge and the invoice split cannot drift.
 */
export const STANDARD_VAT_RATE_BASIS_POINTS = VAT_RATE_BASIS_POINTS;

export interface VatSplit {
  /** Amount exclusive of VAT, halalas. */
  net: number;
  /** VAT, halalas. */
  vat: number;
  /** Amount charged, halalas (= net + vat, exactly). */
  total: number;
}

/**
 * THE pricing rule for tax invoices: the amount the customer is charged
 * INCLUDES VAT (checkout charges the pre-VAT plan price plus VAT, `addVat`).
 * So the invoice total is the payment amount, net = round(total / (1 + rate)) to the nearest halala
 * (half up), and VAT = total - net. Subtotal + VAT = total by construction.
 *
 * Integer-only: net = floor((2 * total * 10000 + d) / (2 * d)) with
 * d = 10000 + rate in basis points. At 15% a tie (exact .5 halala) cannot
 * occur: 2 * total * 10000 / 11500 is never an odd half for integer totals.
 *
 * The rounding rule (nearest halala on the net amount) is this codebase's
 * choice; an accountant should confirm it before real use.
 */
export const splitVatInclusive = (
  totalHalalas: number,
  rateBasisPoints: number = STANDARD_VAT_RATE_BASIS_POINTS,
): VatSplit => {
  if (!Number.isSafeInteger(totalHalalas) || totalHalalas < 0) {
    throw new RangeError("total must be a non-negative integer of halalas");
  }
  if (!Number.isInteger(rateBasisPoints) || rateBasisPoints < 0) {
    throw new RangeError("VAT rate must be a non-negative integer (bp)");
  }
  const divisor = 10_000 + rateBasisPoints;
  const scaled = BigInt(totalHalalas) * 20_000n + BigInt(divisor);
  const net = Number(scaled / (2n * BigInt(divisor)));
  return { net, vat: totalHalalas - net, total: totalHalalas };
};

/** Halalas to SAR as a number with 2 decimals (for the QR fields). */
export const halalasToSar = (halalas: number) => halalas / 100;

/** "1234.56": fixed 2-decimal SAR string from halalas, no float math. */
export const formatHalalas = (halalas: number) => {
  const sign = halalas < 0 ? "-" : "";
  const abs = Math.abs(halalas);
  const riyals = Math.floor(abs / 100);
  const rest = String(abs % 100).padStart(2, "0");
  return `${sign}${riyals}.${rest}`;
};
