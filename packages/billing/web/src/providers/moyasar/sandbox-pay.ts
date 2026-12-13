import { processPayment } from "./payment";
import {
  assertSandboxAllowed,
  findSandboxInvoiceAttempt,
  isBillingSandbox,
  sandboxInvoice,
  sandboxPaymentId,
} from "./sandbox";

import type { PaymentEventCallback } from "../types";
import type { SettleResult } from "./payment";
import type { SandboxOutcome } from "./sandbox";

export interface SandboxInvoiceView {
  id: string;
  status: string;
  amount: number;
  currency: string;
  variantId: string;
  renewal: boolean;
}

/** A sandbox invoice for its pay page; null when unknown or not in sandbox. */
export const getSandboxInvoice = async (
  invoiceId: string,
): Promise<SandboxInvoiceView | null> => {
  if (!isBillingSandbox()) return null;
  assertSandboxAllowed();
  const attempt = await findSandboxInvoiceAttempt(invoiceId);
  if (!attempt) return null;
  const invoice = sandboxInvoice(attempt);
  return {
    id: invoice.id,
    status: invoice.status,
    amount: invoice.amount,
    currency: invoice.currency,
    variantId: attempt.variantId,
    renewal: !!attempt.renewsSubscriptionId,
  };
};

/**
 * The sandbox payer's choice on an open invoice: settled through the same
 * `processPayment` a verified Moyasar webhook runs (same ledger, audit, tax
 * invoice and top-up callbacks). `closed` = already paid, canceled or expired.
 */
export const paySandboxInvoice = async (
  invoiceId: string,
  outcome: SandboxOutcome,
  options: { onPaymentEvent?: PaymentEventCallback } = {},
): Promise<SettleResult | "not_found" | "closed"> => {
  if (!isBillingSandbox()) return "not_found";
  assertSandboxAllowed();
  const attempt = await findSandboxInvoiceAttempt(invoiceId);
  if (!attempt) return "not_found";
  if (sandboxInvoice(attempt).status !== "initiated") return "closed";
  return processPayment(sandboxPaymentId(outcome, attempt.id), {
    onPaymentEvent: options.onPaymentEvent,
    source: "webhook",
  });
};
