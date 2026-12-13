import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

import { generateId } from "@workspace/shared/utils";

/**
 * Seller identity copied onto each invoice when it is issued, so a later
 * change to the platform config never rewrites an issued invoice.
 */
export interface TaxInvoiceSellerSnapshot {
  legalNameAr: string;
  legalNameEn: string | null;
  vatNumber: string;
  crNumber: string | null;
  addressLines: string[];
}

/**
 * One row per seller (keyed by its VAT registration number): the last
 * invoice number issued. It is incremented under a row lock in the same
 * transaction that inserts the invoice, so a rolled-back invoice never uses
 * a number (unlike a Postgres SEQUENCE) and numbers stay gapless.
 */
export const taxInvoiceCounter = pgTable(
  "tax_invoice_counter",
  {
    sellerVatNumber: text().primaryKey(),
    lastNumber: integer().notNull().default(0),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("tax_invoice_counter_nonnegative", sql`${t.lastNumber} >= 0`)],
);

/**
 * A simplified tax invoice (ZATCA phase 1 format) issued for one confirmed
 * payment. Append-only: there is no update or delete path in code, and a
 * database trigger (migration 0038) rejects UPDATE and DELETE. A refund or
 * void is a credit note (#144), never an edit.
 *
 * No foreign keys to tenant or ledger rows on purpose: an issued invoice
 * must survive the deletion of the workspace that bought it.
 * Money is integer halalas; `subtotal + vatAmount = total` is enforced.
 */
export const taxInvoice = pgTable(
  "tax_invoice",
  {
    id: text().primaryKey().$defaultFn(generateId),
    /** The buyer's billing reference (organization id, or user id). */
    referenceId: text().notNull(),
    sellerVatNumber: text().notNull(),
    /** Gapless, strictly increasing per seller. */
    sequenceNumber: integer().notNull(),
    /** Display number: config prefix + zero-padded sequence number. */
    invoiceNumber: text().notNull(),
    invoiceType: text().notNull().default("simplified"),
    status: text().notNull().default("issued"),
    seller: jsonb().$type<TaxInvoiceSellerSnapshot>().notNull(),
    buyerName: text().notNull(),
    buyerVatNumber: text(),
    buyerAddress: text(),
    /** UTC issue time (whole seconds, the value encoded in the QR). */
    issuedAt: timestamp({ withTimezone: true }).notNull(),
    /** When the payment was confirmed by the provider (the supply date). */
    suppliedAt: timestamp({ withTimezone: true }).notNull(),
    currency: text().notNull().default("SAR"),
    subtotal: integer().notNull(),
    vatAmount: integer().notNull(),
    total: integer().notNull(),
    /** VAT rate in basis points (1500 = 15%). */
    vatRateBasisPoints: integer().notNull(),
    /** Base64 of the 5-tag TLV payload, the QR code's content. */
    qrBase64: text().notNull(),
    /** The `payment_event` (type confirmed) row this invoice is for. */
    sourcePaymentEventId: text().notNull(),
    provider: text().notNull(),
    providerPaymentId: text().notNull(),
    attemptId: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.sellerVatNumber, t.sequenceNumber),
    unique().on(t.sourcePaymentEventId),
    unique().on(t.provider, t.providerPaymentId),
    index("tax_invoice_reference_idx").on(t.referenceId, t.issuedAt),
    check("tax_invoice_sequence_positive", sql`${t.sequenceNumber} > 0`),
    check("tax_invoice_type", sql`${t.invoiceType} = 'simplified'`),
    check("tax_invoice_status", sql`${t.status} = 'issued'`),
    check(
      "tax_invoice_amounts",
      sql`${t.subtotal} >= 0 AND ${t.vatAmount} >= 0 AND ${t.subtotal} + ${t.vatAmount} = ${t.total}`,
    ),
  ],
);

/** Line items of a tax invoice; append-only like the invoice. */
export const taxInvoiceLine = pgTable(
  "tax_invoice_line",
  {
    id: text().primaryKey().$defaultFn(generateId),
    invoiceId: text()
      .notNull()
      .references(() => taxInvoice.id, { onDelete: "restrict" }),
    lineNumber: integer().notNull(),
    descriptionAr: text().notNull(),
    descriptionEn: text(),
    quantity: integer().notNull(),
    /** Unit price exclusive of VAT (halalas). */
    unitPrice: integer().notNull(),
    lineNet: integer().notNull(),
    vatAmount: integer().notNull(),
    lineTotal: integer().notNull(),
    vatRateBasisPoints: integer().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.invoiceId, t.lineNumber),
    check("tax_invoice_line_quantity_positive", sql`${t.quantity} > 0`),
    check(
      "tax_invoice_line_amounts",
      sql`${t.lineNet} >= 0 AND ${t.vatAmount} >= 0 AND ${t.lineNet} + ${t.vatAmount} = ${t.lineTotal}`,
    ),
  ],
);

/**
 * One row per seller: the last credit note number issued. Credit notes have
 * their own gapless series, kept exactly like `tax_invoice_counter`.
 */
export const taxCreditNoteCounter = pgTable(
  "tax_credit_note_counter",
  {
    sellerVatNumber: text().primaryKey(),
    lastNumber: integer().notNull().default(0),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("tax_credit_note_counter_nonnegative", sql`${t.lastNumber} >= 0`),
  ],
);

/**
 * A credit note (#144) for one refund or void of an invoiced payment: its
 * own document with its own number, pointing at the invoice it credits,
 * which is never edited. Append-only like the invoice (a database trigger
 * rejects UPDATE and DELETE). Amounts are the positive sums credited, split
 * like the invoice, and all credit notes of an invoice together never exceed
 * it. Like the invoice, no foreign keys to tenant or ledger rows.
 */
export const taxCreditNote = pgTable(
  "tax_credit_note",
  {
    id: text().primaryKey().$defaultFn(generateId),
    /** The buyer's billing reference (organization id, or user id). */
    referenceId: text().notNull(),
    /** The invoice this credit note corrects. */
    invoiceId: text()
      .notNull()
      .references(() => taxInvoice.id, { onDelete: "restrict" }),
    /** That invoice's number, as printed on the credit note. */
    invoiceNumber: text().notNull(),
    sellerVatNumber: text().notNull(),
    /** Gapless, strictly increasing per seller; separate from invoices. */
    sequenceNumber: integer().notNull(),
    /** Display number: config prefix + `-CN-` + zero-padded sequence number. */
    creditNoteNumber: text().notNull(),
    /** `refund` or `void`: why the amount is credited. */
    reason: text().notNull(),
    seller: jsonb().$type<TaxInvoiceSellerSnapshot>().notNull(),
    buyerName: text().notNull(),
    /** UTC issue time (whole seconds, the value encoded in the QR). */
    issuedAt: timestamp({ withTimezone: true }).notNull(),
    currency: text().notNull().default("SAR"),
    subtotal: integer().notNull(),
    vatAmount: integer().notNull(),
    total: integer().notNull(),
    /** VAT rate in basis points (1500 = 15%), the credited invoice's rate. */
    vatRateBasisPoints: integer().notNull(),
    /** Base64 of the 5-tag TLV payload, the QR code's content. */
    qrBase64: text().notNull(),
    /** The `payment_event` (type refunded or voided) row it is for. */
    sourcePaymentEventId: text().notNull(),
    provider: text().notNull(),
    providerPaymentId: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.sellerVatNumber, t.sequenceNumber),
    unique().on(t.sourcePaymentEventId),
    index("tax_credit_note_reference_idx").on(t.referenceId, t.issuedAt),
    index("tax_credit_note_invoice_idx").on(t.invoiceId),
    check("tax_credit_note_sequence_positive", sql`${t.sequenceNumber} > 0`),
    check("tax_credit_note_reason", sql`${t.reason} IN ('refund', 'void')`),
    check(
      "tax_credit_note_amounts",
      sql`${t.subtotal} >= 0 AND ${t.vatAmount} >= 0 AND ${t.total} > 0 AND ${t.subtotal} + ${t.vatAmount} = ${t.total}`,
    ),
  ],
);

export type SelectTaxInvoice = typeof taxInvoice.$inferSelect;
export type InsertTaxInvoice = typeof taxInvoice.$inferInsert;
export type SelectTaxInvoiceLine = typeof taxInvoiceLine.$inferSelect;
export type InsertTaxInvoiceLine = typeof taxInvoiceLine.$inferInsert;
export type SelectTaxCreditNote = typeof taxCreditNote.$inferSelect;
export type InsertTaxCreditNote = typeof taxCreditNote.$inferInsert;
