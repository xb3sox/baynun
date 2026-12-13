/**
 * The billing sandbox's hosted invoice page (`BILLING_PROVIDER=sandbox`,
 * local/e2e only). It stands in for Moyasar's hosted invoice: the payer
 * picks "pay" or "fail", and the choice settles through the same handler as a
 * verified Moyasar webhook. Every route answers 404 outside the sandbox, and
 * the sandbox itself refuses to run in production outside a local run
 * (billing-web `moyasar/sandbox-guard.ts`).
 */
import { Hono } from "hono";
import { html } from "hono/html";
import * as z from "zod";

import {
  getSandboxInvoice,
  paySandboxInvoice,
  SANDBOX_OUTCOMES,
} from "@workspace/billing-web/moyasar";

import { onPaymentEvent } from "./payment-events";

const payFormSchema = z.object({
  outcome: z.enum(SANDBOX_OUTCOMES),
  success: z.string().optional(),
  back: z.string().optional(),
});

/** Only same-origin return URLs: the page must not become an open redirect. */
const sameOrigin = (raw: string | undefined, requestUrl: string) => {
  const origin = new URL(requestUrl).origin;
  if (!raw) return `${origin}/`;
  try {
    const url = new URL(raw, origin);
    return url.origin === origin ? url.href : `${origin}/`;
  } catch {
    return `${origin}/`;
  }
};

const formatAmount = (amount: number, currency: string) =>
  `${(amount / 100).toFixed(2)} ${currency}`;

export const billingSandboxRouter = new Hono()
  .get("/invoices/:id", async (c) => {
    const invoice = await getSandboxInvoice(c.req.param("id"));
    if (!invoice) return c.notFound();
    const success = sameOrigin(c.req.query("success"), c.req.url);
    const back = sameOrigin(c.req.query("back"), c.req.url);
    const open = invoice.status === "initiated";
    return c.html(html`<!doctype html>
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="robots" content="noindex" />
          <title>Sandbox invoice</title>
        </head>
        <body>
          <main>
            <h1>Sandbox invoice</h1>
            <p>Test payments only. No money moves and Moyasar is not called.</p>
            <dl>
              <dt>Item</dt>
              <dd>
                ${invoice.variantId}${invoice.renewal ? " (renewal)" : ""}
              </dd>
              <dt>Amount</dt>
              <dd>${formatAmount(invoice.amount, invoice.currency)}</dd>
              <dt>Status</dt>
              <dd data-testid="sandbox-invoice-status">${invoice.status}</dd>
            </dl>
            ${
              open
                ? SANDBOX_OUTCOMES.map(
                    (outcome) =>
                      html`<form method="post" action="${invoice.id}/pay">
                        <input
                          type="hidden"
                          name="outcome"
                          value="${outcome}"
                        />
                        <input
                          type="hidden"
                          name="success"
                          value="${success}"
                        />
                        <input type="hidden" name="back" value="${back}" />
                        <button type="submit">
                          ${outcome === "paid" ? "Pay" : "Fail payment"}
                        </button>
                      </form>`,
                  )
                : ""
            }
            <p><a href="${back}">Back</a></p>
          </main>
        </body>
      </html>`);
  })
  .post("/invoices/:id/pay", async (c) => {
    const id = c.req.param("id");
    const form = payFormSchema.safeParse(await c.req.parseBody());
    if (!form.success) return c.text("Invalid payment form", 400);
    const result = await paySandboxInvoice(id, form.data.outcome, {
      onPaymentEvent,
    });
    if (result === "not_found") return c.notFound();
    if (result === "closed") return c.text("This invoice is closed", 409);
    if (form.data.outcome === "paid") {
      return c.redirect(sameOrigin(form.data.success, c.req.url), 303);
    }
    // A failed payment leaves the invoice open: back to it to retry.
    const page = new URL(`../${encodeURIComponent(id)}`, c.req.url);
    page.search = new URLSearchParams({
      success: sameOrigin(form.data.success, c.req.url),
      back: sameOrigin(form.data.back, c.req.url),
    }).toString();
    return c.redirect(page.href, 303);
  });
