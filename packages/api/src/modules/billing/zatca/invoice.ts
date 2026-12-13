import { and, desc, eq, sql } from "@workspace/db";
import {
  organization,
  paymentAttempt,
  paymentEvent,
  taxCreditNoteCounter,
  taxInvoice,
  taxInvoiceCounter,
  taxInvoiceLine,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { variantLineText } from "./line-text";
import { getSellerProfile } from "./seller";
import { buildQrFields, zatcaQrBase64 } from "./tlv";
import {
  halalasToSar,
  splitVatInclusive,
  STANDARD_VAT_RATE_BASIS_POINTS,
} from "./vat";

import type { SellerProfile, SellerProfileStatus } from "./seller";
import type {
  BillingPaymentEvent,
  BillingTx,
} from "@workspace/billing-web/server";
import type {
  SelectTaxInvoice,
  SelectTaxInvoiceLine,
} from "@workspace/db/schema";

const INVOICE_CURRENCY = "SAR";
const SEQUENCE_DIGITS = 6;

export const formatInvoiceNumber = (prefix: string, sequence: number) =>
  `${prefix}-${String(sequence).padStart(SEQUENCE_DIGITS, "0")}`;

/** QR timestamp format: UTC, whole seconds, `YYYY-MM-DDTHH:mm:ssZ`. */
export const qrTimestamp = (date: Date) =>
  `${date.toISOString().slice(0, 19)}Z`;

/**
 * Takes the next invoice number for a seller. The upsert locks the seller's
 * counter row until the caller's transaction ends (same effect as
 * `SELECT ... FOR UPDATE` + `UPDATE`, and also safe for the very first
 * invoice), so concurrent issuers queue and numbers never repeat. A rollback
 * of the caller's transaction rolls the increment back too: no gaps.
 * The clock is read after the lock, so a later number never carries an
 * earlier issue time. Credit notes pass their own counter: a separate series.
 */
export const allocateInvoiceNumber = async (
  tx: BillingTx,
  sellerVatNumber: string,
  counter:
    | typeof taxInvoiceCounter
    | typeof taxCreditNoteCounter = taxInvoiceCounter,
) => {
  const [row] = await tx
    .insert(counter)
    .values({ sellerVatNumber, lastNumber: 1 })
    .onConflictDoUpdate({
      target: counter.sellerVatNumber,
      set: {
        lastNumber: sql`${counter.lastNumber} + 1`,
        updatedAt: sql`now()`,
      },
    })
    .returning({
      sequence: counter.lastNumber,
      lockedAt: sql<string | Date>`clock_timestamp()`,
    });
  if (!row) throw new Error("invoice counter allocation failed");
  const lockedAt = new Date(row.lockedAt);
  // Whole seconds: the stored time is exactly the one encoded in the QR.
  lockedAt.setUTCMilliseconds(0);
  return { sequence: row.sequence, issuedAt: lockedAt };
};

const buyerOf = async (tx: BillingTx, referenceId: string) => {
  const [org] = await tx
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, referenceId));
  if (org) return org.name;
  const [person] = await tx
    .select({ name: user.name })
    .from(user)
    .where(eq(user.id, referenceId));
  return person?.name ?? referenceId;
};

export interface IssueOptions {
  /** The seller profile to use; defaults to the deployment's env. */
  seller?: SellerProfileStatus;
}

/**
 * Issues the simplified tax invoice for one confirmed payment, inside the
 * transaction that wrote its `payment_event` row: both commit or neither
 * does. Exactly once per ledger row (unique `source_payment_event_id`; the
 * check runs before a number is taken, so a repeat never burns a number).
 * Returns null and writes nothing when invoicing is off (seller profile
 * incomplete), for a non-SAR payment, or for a non-confirmed event.
 */
export const issueTaxInvoice = async (
  event: BillingPaymentEvent,
  tx: BillingTx,
  { seller = getSellerProfile() }: IssueOptions = {},
): Promise<SelectTaxInvoice | null> => {
  if (event.type !== "payment.confirmed" || !event.eventId) return null;
  if (!seller.enabled) return null;
  if (event.currency.toUpperCase() !== INVOICE_CURRENCY) {
    logger.error(
      `[zatca] payment event ${event.eventId} is ${event.currency}, not SAR; no tax invoice issued`,
    );
    return null;
  }

  // The ledger row must exist in this transaction: no invoice without it.
  const [ledger] = await tx
    .select()
    .from(paymentEvent)
    .where(
      and(
        eq(paymentEvent.id, event.eventId),
        eq(paymentEvent.type, "confirmed"),
        eq(paymentEvent.referenceId, event.referenceId),
      ),
    );
  if (!ledger) throw new Error(`ledger row ${event.eventId} not found`);

  const [existing] = await tx
    .select()
    .from(taxInvoice)
    .where(eq(taxInvoice.sourcePaymentEventId, ledger.id));
  if (existing) return existing;

  const [attempt] = await tx
    .select({ interval: paymentAttempt.interval })
    .from(paymentAttempt)
    .where(eq(paymentAttempt.id, ledger.attemptId));
  const descriptions = variantLineText(
    event.variantId,
    attempt?.interval ?? null,
  );
  const buyerName = await buyerOf(tx, ledger.referenceId);

  const split = splitVatInclusive(
    ledger.amount,
    STANDARD_VAT_RATE_BASIS_POINTS,
  );
  const profile: SellerProfile = seller.profile;

  // Last: the counter row stays locked only until this transaction commits.
  const { sequence, issuedAt } = await allocateInvoiceNumber(
    tx,
    profile.vatNumber,
  );
  const qrBase64 = zatcaQrBase64(
    buildQrFields(
      { name: profile.legalNameAr, vatNumber: profile.vatNumber },
      {
        timestamp: qrTimestamp(issuedAt),
        totalWithVat: halalasToSar(split.total),
        vatAmount: halalasToSar(split.vat),
      },
    ),
  );

  const [invoice] = await tx
    .insert(taxInvoice)
    .values({
      referenceId: ledger.referenceId,
      sellerVatNumber: profile.vatNumber,
      sequenceNumber: sequence,
      invoiceNumber: formatInvoiceNumber(profile.invoicePrefix, sequence),
      seller: {
        legalNameAr: profile.legalNameAr,
        legalNameEn: profile.legalNameEn,
        vatNumber: profile.vatNumber,
        crNumber: profile.crNumber,
        addressLines: profile.addressLines,
      },
      buyerName,
      issuedAt,
      suppliedAt: ledger.occurredAt,
      currency: INVOICE_CURRENCY,
      subtotal: split.net,
      vatAmount: split.vat,
      total: split.total,
      vatRateBasisPoints: STANDARD_VAT_RATE_BASIS_POINTS,
      qrBase64,
      sourcePaymentEventId: ledger.id,
      provider: ledger.provider,
      providerPaymentId: ledger.providerPaymentId,
      attemptId: ledger.attemptId,
    })
    .returning();
  if (!invoice) throw new Error("tax invoice insert failed");

  await tx.insert(taxInvoiceLine).values({
    invoiceId: invoice.id,
    lineNumber: 1,
    descriptionAr: descriptions.ar,
    descriptionEn: descriptions.en,
    quantity: 1,
    unitPrice: split.net,
    lineNet: split.net,
    vatAmount: split.vat,
    lineTotal: split.total,
    vatRateBasisPoints: STANDARD_VAT_RATE_BASIS_POINTS,
  });
  logger.info(
    `[zatca] issued ${invoice.invoiceNumber} for payment event ${ledger.id}`,
  );
  return invoice;
};

export interface TaxInvoiceSummary {
  id: string;
  invoiceNumber: string;
  issuedAt: string;
  total: number;
  currency: string;
}

/** A workspace's invoices, newest first. Tenant-scoped by `referenceId`. */
export const listTaxInvoices = async (
  referenceId: string,
): Promise<TaxInvoiceSummary[]> => {
  const rows = await db
    .select({
      id: taxInvoice.id,
      invoiceNumber: taxInvoice.invoiceNumber,
      issuedAt: taxInvoice.issuedAt,
      total: taxInvoice.total,
      currency: taxInvoice.currency,
    })
    .from(taxInvoice)
    .where(eq(taxInvoice.referenceId, referenceId))
    // Unpaged on purpose: one small row per paid period (a monthly plan is
    // 12 a year), and every issued invoice must stay reachable.
    .orderBy(desc(taxInvoice.issuedAt), desc(taxInvoice.sequenceNumber));
  return rows.map((row) => ({ ...row, issuedAt: row.issuedAt.toISOString() }));
};

export interface TaxInvoiceDetail {
  invoice: Omit<SelectTaxInvoice, "issuedAt" | "suppliedAt" | "createdAt"> & {
    issuedAt: string;
    suppliedAt: string;
    createdAt: string;
  };
  lines: Omit<SelectTaxInvoiceLine, "createdAt">[];
}

/**
 * One invoice with its lines, only if it belongs to `referenceId`: an id
 * from another tenant reads as not found.
 */
export const getTaxInvoice = async (
  referenceId: string,
  invoiceId: string,
): Promise<TaxInvoiceDetail | null> => {
  const [invoice] = await db
    .select()
    .from(taxInvoice)
    .where(
      and(
        eq(taxInvoice.id, invoiceId),
        eq(taxInvoice.referenceId, referenceId),
      ),
    );
  if (!invoice) return null;
  const lines = await db
    .select()
    .from(taxInvoiceLine)
    .where(eq(taxInvoiceLine.invoiceId, invoice.id))
    .orderBy(taxInvoiceLine.lineNumber);
  return {
    invoice: {
      ...invoice,
      issuedAt: invoice.issuedAt.toISOString(),
      suppliedAt: invoice.suppliedAt.toISOString(),
      createdAt: invoice.createdAt.toISOString(),
    },
    lines: lines.map(({ createdAt: _createdAt, ...line }) => line),
  };
};
