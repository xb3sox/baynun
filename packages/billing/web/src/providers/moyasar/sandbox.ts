import { and, eq } from "@workspace/db";
import { paymentAttempt } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { BillingProvider } from "../types";
import { env } from "./env";
import { SETTLED_STATUSES } from "./lifecycle";
import { isSandboxAllowed } from "./sandbox-guard";

import type { CreateInvoiceInput, MoyasarInvoice, MoyasarPayment } from "./api";
import type { SelectPaymentAttempt } from "@workspace/db/schema";

/**
 * Local/e2e billing sandbox (`BILLING_PROVIDER=sandbox`): answers the four
 * Moyasar API calls in-app, so checkout, renewal and top-up run the real
 * Moyasar code (settlement, reconciliation, ledger, audit) with no Moyasar
 * account and no network call. In a production build it runs only for a local
 * run (`sandbox-guard.ts`; the E2E suite is one): anywhere else the production
 * startup guard refuses it and every call fails.
 *
 * It keeps no state of its own: an invoice is its `payment_attempt` row
 * (`sbx_inv_<attemptId>`), and a payment is derived from its id
 * (`sbx_pay_<paid|failed>_<attemptId>`). So the web app and the worker see the
 * same invoices through the database. The one exception is a canceled
 * invoice, remembered per process (reconciliation still expires it at its own
 * deadline).
 *
 * A payer "pays" on the sandbox invoice page (`SANDBOX_INVOICE_PATH`), which
 * runs the same settlement as a verified Moyasar webhook.
 */
export const isBillingSandbox = () => env.BILLING_PROVIDER === "sandbox";

/** The API route that serves a sandbox invoice's pay page. */
export const SANDBOX_INVOICE_PATH = "/api/billing/sandbox/invoices";

export const SANDBOX_OUTCOMES = ["paid", "failed"] as const;
export type SandboxOutcome = (typeof SANDBOX_OUTCOMES)[number];

const INVOICE_PREFIX = "sbx_inv_";
const PAYMENT_PATTERN = /^sbx_pay_(paid|failed)_(.+)$/;

/** Invoices canceled in this process (see above). */
const canceled = new Set<string>();

export const assertSandboxAllowed = () => {
  if (!isSandboxAllowed(process.env)) {
    throw new Error(
      "The billing sandbox runs in production only for a local run (ALLOW_LOCAL_PRODUCTION=true with a localhost URL)",
    );
  }
};

export const sandboxPaymentId = (outcome: SandboxOutcome, attemptId: string) =>
  `sbx_pay_${outcome}_${attemptId}`;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const notFound = () => json(404, { type: "not_found" });

const findAttempt = async (attemptId: string) => {
  const [row] = await db
    .select()
    .from(paymentAttempt)
    .where(
      and(
        eq(paymentAttempt.id, attemptId),
        eq(paymentAttempt.provider, BillingProvider.MOYASAR),
      ),
    );
  return row ?? null;
};

/** The attempt behind a sandbox invoice id, once the invoice is bound to it. */
export const findSandboxInvoiceAttempt = async (invoiceId: string) => {
  if (!invoiceId.startsWith(INVOICE_PREFIX)) return null;
  const attempt = await findAttempt(invoiceId.slice(INVOICE_PREFIX.length));
  return attempt?.providerInvoiceId === invoiceId ? attempt : null;
};

const metadataOf = (attempt: SelectPaymentAttempt) => ({
  attemptId: attempt.id,
  referenceId: attempt.referenceId,
  variantId: attempt.variantId,
});

const invoiceStatus = (attempt: SelectPaymentAttempt, id: string) => {
  if (
    attempt.providerPaymentId?.startsWith("sbx_pay_paid_") &&
    ((SETTLED_STATUSES as readonly string[]).includes(attempt.status) ||
      attempt.status === "refunded" ||
      attempt.status === "voided")
  ) {
    return "paid";
  }
  if (canceled.has(id)) return "canceled";
  if (attempt.status === "expired") return "expired";
  return "initiated";
};

export const sandboxInvoice = (
  attempt: SelectPaymentAttempt,
): MoyasarInvoice => {
  const id = attempt.providerInvoiceId ?? `${INVOICE_PREFIX}${attempt.id}`;
  const payment = attempt.providerPaymentId;
  return {
    id,
    status: invoiceStatus(attempt, id),
    amount: attempt.amount,
    currency: attempt.currency,
    url: attempt.providerInvoiceUrl ?? undefined,
    metadata: metadataOf(attempt),
    // Reconciliation falls back to the attempt's own deadline.
    expired_at: null,
    payments: payment?.startsWith("sbx_pay_")
      ? [{ id: payment, status: PAYMENT_PATTERN.exec(payment)?.[1] ?? "" }]
      : [],
  };
};

const createInvoice = (input: CreateInvoiceInput) => {
  const attemptId = input.metadata.attemptId;
  if (!attemptId) return json(400, { type: "invalid_request_error" });
  const id = `${INVOICE_PREFIX}${attemptId}`;
  const query = new URLSearchParams({
    success: input.success_url,
    back: input.back_url,
  });
  // The app's public URL, as the worker's renewal links use it.
  const base = process.env.URL?.trim().replace(/\/$/, "") ?? "";
  return json(201, {
    id,
    status: "initiated",
    amount: input.amount,
    currency: input.currency,
    url: `${base}${SANDBOX_INVOICE_PATH}/${id}?${query.toString()}`,
    metadata: input.metadata,
    expired_at: input.expired_at,
    payments: [],
  } satisfies MoyasarInvoice);
};

const fetchPayment = async (paymentId: string) => {
  const match = PAYMENT_PATTERN.exec(paymentId);
  if (!match) return notFound();
  const attempt = await findAttempt(match[2]!);
  if (!attempt?.providerInvoiceId) return notFound();
  const at = new Date().toISOString();
  return json(200, {
    id: paymentId,
    status: match[1]!,
    amount: attempt.amount,
    currency: attempt.currency,
    refunded: 0,
    invoice_id: attempt.providerInvoiceId,
    metadata: metadataOf(attempt),
    created_at: at,
    updated_at: at,
  } satisfies MoyasarPayment);
};

/** Moyasar's REST API, answered from the database. Same paths as `api.ts`. */
export const sandboxFetch = async (
  path: string,
  init?: RequestInit,
): Promise<Response> => {
  assertSandboxAllowed();
  const method = init?.method ?? "GET";
  if (method === "POST" && path === "/invoices") {
    if (typeof init?.body !== "string") return json(400, {});
    return createInvoice(JSON.parse(init.body) as CreateInvoiceInput);
  }
  const [, kind, rawId, action] =
    /^\/(invoices|payments)\/([^/]+)(\/cancel)?$/.exec(path) ?? [];
  if (!kind || !rawId) return notFound();
  const id = decodeURIComponent(rawId);
  if (kind === "payments") {
    return method === "GET" && !action ? fetchPayment(id) : notFound();
  }

  const attempt = await findSandboxInvoiceAttempt(id);
  if (!attempt) return notFound();
  if (method === "PUT" && action) {
    const invoice = sandboxInvoice(attempt);
    if (invoice.status === "paid") return json(400, { type: "invalid" });
    canceled.add(id);
    return json(200, { ...invoice, status: "canceled" });
  }
  return method === "GET" && !action
    ? json(200, sandboxInvoice(attempt))
    : notFound();
};
