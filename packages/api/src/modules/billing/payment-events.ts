import { auditPaymentEvent } from "./audit";
import { grantTopUpCredits, revokeTopUpCredits } from "./credits";
import { issueCreditNote } from "./zatca/credit-note";
import { issueTaxInvoice } from "./zatca/invoice";

import type {
  BillingPaymentEvent,
  BillingTx,
} from "@workspace/billing-web/server";

/**
 * Everything a verified payment event does on our side, inside the
 * payment's own transaction (webhook and reconciliation alike): the audit
 * row, then, for a confirmed payment, its tax invoice and any top-up
 * credits (#412); a refund or void gets a credit note against that invoice
 * (#144; issued invoices are never edited), and one that ends a top-up
 * revokes its credits. If any write fails, the ledger row rolls back with
 * it and the event is retried.
 */
export const onPaymentEvent = async (
  event: BillingPaymentEvent,
  tx: BillingTx,
) => {
  await auditPaymentEvent(event, tx);
  if (event.type === "payment.confirmed") {
    await issueTaxInvoice(event, tx);
    await grantTopUpCredits(event, tx);
  }
  if (event.type === "payment.refunded" || event.type === "payment.voided") {
    await issueCreditNote(event, tx);
  }
  await revokeTopUpCredits(event, tx);
};
