import { and, eq, inArray, sql } from "@workspace/db";
import {
  paymentEvent,
  taxCreditNote,
  taxCreditNoteCounter,
  taxInvoice,
} from "@workspace/db/schema";
import { logger } from "@workspace/shared/logger";

import {
  allocateInvoiceNumber,
  formatInvoiceNumber,
  qrTimestamp,
} from "./invoice";
import { getSellerProfile } from "./seller";
import { buildQrFields, zatcaQrBase64 } from "./tlv";
import { halalasToSar, splitVatInclusive } from "./vat";

import type { IssueOptions } from "./invoice";
import type {
  BillingPaymentEvent,
  BillingTx,
} from "@workspace/billing-web/server";
import type { SelectTaxCreditNote } from "@workspace/db/schema";

/** Credit note display number: `<prefix>-CN-000001`, its own series. */
export const formatCreditNoteNumber = (prefix: string, sequence: number) =>
  formatInvoiceNumber(`${prefix}-CN`, sequence);

const REASON_BY_TYPE = { refunded: "refund", voided: "void" } as const;

/**
 * Issues the credit note for one refund or void of an invoiced payment,
 * inside the transaction that wrote its `payment_event` row: both commit or
 * neither does. The invoice it credits is the payment's tax invoice, which
 * is never edited. Exactly once per ledger row (unique
 * `source_payment_event_id`; checked before a number is taken).
 *
 * Amount: a refund credits up to the payment's cumulative refunded total, a
 * void the whole invoice, minus what earlier credit notes of that invoice
 * already credited; so all credit notes of an invoice add up to at most the
 * invoice, and a full reversal to exactly its net, VAT and total (the VAT of
 * each is the split of the new cumulative total minus the split of the old).
 *
 * Returns null and writes nothing when invoicing is off, when the payment
 * has no tax invoice (never invoiced: invoicing was off, non-SAR, or voided
 * before capture), when nothing is left to credit, or for another event.
 */
export const issueCreditNote = async (
  event: BillingPaymentEvent,
  tx: BillingTx,
  { seller = getSellerProfile() }: IssueOptions = {},
): Promise<SelectTaxCreditNote | null> => {
  if (event.type !== "payment.refunded" && event.type !== "payment.voided") {
    return null;
  }
  if (!event.eventId || !seller.enabled) return null;

  // The ledger row must exist in this transaction: no credit note without it.
  const [ledger] = await tx
    .select()
    .from(paymentEvent)
    .where(
      and(
        eq(paymentEvent.id, event.eventId),
        inArray(paymentEvent.type, ["refunded", "voided"]),
        eq(paymentEvent.referenceId, event.referenceId),
      ),
    );
  if (!ledger) throw new Error(`ledger row ${event.eventId} not found`);
  if (ledger.type !== "refunded" && ledger.type !== "voided") return null;

  const [existing] = await tx
    .select()
    .from(taxCreditNote)
    .where(eq(taxCreditNote.sourcePaymentEventId, ledger.id));
  if (existing) return existing;

  // Locked so the credit notes of one invoice are issued one at a time and
  // each sees what the previous ones credited. (A row lock does not fire
  // the append-only trigger.)
  const [invoice] = await tx
    .select()
    .from(taxInvoice)
    .where(
      and(
        eq(taxInvoice.provider, ledger.provider),
        eq(taxInvoice.providerPaymentId, ledger.providerPaymentId),
        eq(taxInvoice.referenceId, ledger.referenceId),
      ),
    )
    .for("update");
  if (!invoice) {
    logger.warn(
      `[zatca] ${ledger.type} payment event ${ledger.id} has no tax invoice; no credit note issued`,
    );
    return null;
  }

  const [credited] = await tx
    .select({
      total: sql<number>`COALESCE(SUM(${taxCreditNote.total}), 0)::int`,
    })
    .from(taxCreditNote)
    .where(eq(taxCreditNote.invoiceId, invoice.id));
  const before = credited?.total ?? 0;
  const after =
    ledger.type === "voided"
      ? invoice.total
      : Math.min(ledger.refundedTotal, invoice.total);
  if (after <= before) {
    logger.warn(
      `[zatca] ${ledger.type} payment event ${ledger.id}: ${invoice.invoiceNumber} is already credited up to ${before}; no credit note issued`,
    );
    return null;
  }
  const rate = invoice.vatRateBasisPoints;
  const total = after - before;
  const vatAmount =
    splitVatInclusive(after, rate).vat - splitVatInclusive(before, rate).vat;

  // Last: the counter row stays locked only until this transaction commits.
  const { sequence, issuedAt } = await allocateInvoiceNumber(
    tx,
    invoice.sellerVatNumber,
    taxCreditNoteCounter,
  );
  // The seller of the credited invoice, as printed on it.
  const qrBase64 = zatcaQrBase64(
    buildQrFields(
      { name: invoice.seller.legalNameAr, vatNumber: invoice.sellerVatNumber },
      {
        timestamp: qrTimestamp(issuedAt),
        totalWithVat: halalasToSar(total),
        vatAmount: halalasToSar(vatAmount),
      },
    ),
  );

  const [note] = await tx
    .insert(taxCreditNote)
    .values({
      referenceId: invoice.referenceId,
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      sellerVatNumber: invoice.sellerVatNumber,
      sequenceNumber: sequence,
      creditNoteNumber: formatCreditNoteNumber(
        seller.profile.invoicePrefix,
        sequence,
      ),
      reason: REASON_BY_TYPE[ledger.type],
      seller: invoice.seller,
      buyerName: invoice.buyerName,
      issuedAt,
      currency: invoice.currency,
      subtotal: total - vatAmount,
      vatAmount,
      total,
      vatRateBasisPoints: rate,
      qrBase64,
      sourcePaymentEventId: ledger.id,
      provider: ledger.provider,
      providerPaymentId: ledger.providerPaymentId,
    })
    .returning();
  if (!note) throw new Error("credit note insert failed");
  logger.info(
    `[zatca] issued ${note.creditNoteNumber} crediting ${invoice.invoiceNumber} for payment event ${ledger.id}`,
  );
  return note;
};
