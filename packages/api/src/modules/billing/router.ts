import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import * as z from "zod";

import { Permissions, User } from "@workspace/auth";
import { PAID_CHECKOUT_ENABLED, findTopUpPackById } from "@workspace/billing";
import { SELECTED_BILLING_CAPABILITIES } from "@workspace/billing-web/provider";
import {
  cancelSubscriptionSchema,
  checkoutSchema,
  getBillingPortalSchema,
  getCancelOptionsSchema,
  getSummarySchema,
  getUsageSchema,
} from "@workspace/billing-web/schema";
import * as web from "@workspace/billing-web/server";
import {
  getCustomersByReferenceId,
  getCustomersWithPurchasesByReferenceId,
} from "@workspace/billing/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import {
  assertOrganizationTwoFactor,
  enforceAuth,
  enforceVerifiedUser,
  enforceOrganizationPermission,
  validate,
} from "../../middleware";
import { extractRequestAuditMeta } from "../audit/service";
import { recordBillingAudit } from "./audit";
import { cancelSubscription, getCancelOptions } from "./cancel";
import {
  countActiveCredits,
  creditPeriodEnd,
  creditsRemaining,
} from "./credits";
import {
  enforcedConversationLimit,
  getOpenRenewal,
  getWorkspaceQuotaUsage,
  resolveBillingStatus,
  resolveWorkspaceEntitlements,
} from "./entitlements";
import { onPaymentEvent } from "./payment-events";
import { billingSandboxRouter } from "./sandbox";
import { getWorkspaceWhatsAppFees } from "./whatsapp-fees";
import {
  billingEmailUnsubscribePath,
  unsubscribeBillingEmail,
} from "./win-back";
import { getTaxInvoice, listTaxInvoices } from "./zatca/invoice";

const enforceAccessToReference = (permissions: Permissions["billing"]) =>
  createMiddleware<
    {
      Variables: {
        user: User;
      };
    },
    string,
    {
      out: {
        json: {
          referenceId?: string;
        };
      };
    }
  >(async (c, next) => {
    const referenceId =
      c.req.valid("json")?.referenceId ??
      c.req.query("referenceId") ??
      c.var.user.id;
    const user = c.var.user;

    if (referenceId === user.id) {
      return next();
    }

    // Issue #151: workspace billing is org-scoped too.
    await assertOrganizationTwoFactor({
      organizationId: referenceId,
      userId: user.id,
    });

    return enforceOrganizationPermission({
      organizationId: referenceId,
      permissions: {
        billing: permissions,
      },
    })(c, next);
  });

export const billingRouter = new Hono()
  .get(
    "/summary",
    validate("query", getSummarySchema),
    enforceAuth,
    enforceAccessToReference(["read"]),
    async (c) =>
      c.json(
        await getCustomersWithPurchasesByReferenceId(
          c.req.valid("query").referenceId ?? c.var.user.id,
        ),
      ),
  )
  .get(
    "/entitlements",
    validate("query", getSummarySchema),
    enforceAuth,
    enforceAccessToReference(["read"]),
    async (c) => {
      const workspaceId = c.req.valid("query").referenceId ?? c.var.user.id;
      const now = new Date();
      const [
        { plan, limits, customers, trial },
        quotaUsage,
        activeCredits,
        renewal,
        whatsappFees,
      ] = await Promise.all([
        resolveWorkspaceEntitlements(workspaceId, now),
        getWorkspaceQuotaUsage(workspaceId, now),
        countActiveCredits(workspaceId, now),
        getOpenRenewal(workspaceId),
        getWorkspaceWhatsAppFees(workspaceId),
      ]);
      const billing = await resolveBillingStatus(customers, plan);
      // Purchased credits (#412) extend the monthly AI allowance as enforced;
      // the plan allowance is spent first (#413).
      const usage = {
        ...quotaUsage,
        activeCredits,
        // Null while purchased credits lift the conversation limit.
        conversationLimit: enforcedConversationLimit(limits, activeCredits),
        // ISO start of the next UTC month, when both monthly limits reset.
        resetsAt: creditPeriodEnd(now).toISOString(),
        creditsRemaining: creditsRemaining({
          used: quotaUsage.monthlyMessagesUsed,
          planLimit: limits.maxMonthlyMessages,
          credits: activeCredits,
        }),
        // Null (line hidden) until the owner passes WhatsApp fees through.
        whatsappFees,
      };
      // The 14-day trial (#71): ISO end and whether it still runs.
      const trialStatus = trial
        ? { endsAt: trial.endsAt.toISOString(), isActive: trial.isActive }
        : null;
      return c.json({
        plan,
        limits,
        usage,
        billing,
        renewal,
        trial: trialStatus,
      });
    },
  )
  // Tax invoices: owner/admin only (billing `create`, which members lack),
  // tenant from the query checked against membership; never cached. Off
  // (an empty list, a 404 per invoice) while the provider sends its own
  // invoices (Stripe, #839).
  .get(
    "/invoices",
    validate("query", getSummarySchema),
    enforceAuth,
    enforceAccessToReference(["create"]),
    async (c) => {
      c.header("Cache-Control", "no-store");
      if (!SELECTED_BILLING_CAPABILITIES.taxInvoices) return c.json([]);
      const referenceId = c.req.valid("query").referenceId ?? c.var.user.id;
      return c.json(await listTaxInvoices(referenceId));
    },
  )
  .get(
    "/invoices/:invoiceId",
    validate("param", z.object({ invoiceId: z.string().min(1).max(64) })),
    validate("query", getSummarySchema),
    enforceAuth,
    enforceAccessToReference(["create"]),
    async (c) => {
      c.header("Cache-Control", "no-store");
      const referenceId = c.req.valid("query").referenceId ?? c.var.user.id;
      const detail = SELECTED_BILLING_CAPABILITIES.taxInvoices
        ? await getTaxInvoice(referenceId, c.req.valid("param").invoiceId)
        : null;
      if (!detail) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Invoice not found",
        });
      }
      return c.json(detail);
    },
  )
  .get(
    "/usage/:meterId",
    validate("query", getUsageSchema),
    enforceAuth,
    enforceAccessToReference(["read"]),
    async (c) => {
      const customers = await getCustomersByReferenceId(
        c.req.valid("query").referenceId,
        {
          provider: web.provider,
        },
      );

      const usage = await Promise.all(
        customers.map(async (customer) =>
          web.getUsage({
            ...c.req.valid("query"),
            meterId: c.req.param("meterId"),
            externalId: customer.externalId,
          }),
        ),
      );

      return c.json({
        usage: usage.reduce((acc, curr) => acc + curr.usage, 0),
      });
    },
  )
  // The plan prices this workspace would pay now (#1033): for those who can
  // buy a plan, decided from the workspace alone.
  .get(
    "/founding",
    validate("query", getSummarySchema),
    enforceAuth,
    enforceAccessToReference(["create"]),
    async (c) => {
      c.header("Cache-Control", "no-store");
      return c.json(
        await web.quotePlans(c.req.valid("query").referenceId ?? c.var.user.id),
      );
    },
  )
  .post(
    "/checkout",
    validate("json", checkoutSchema),
    enforceAuth,
    enforceVerifiedUser,
    enforceAccessToReference(["create"]),
    async (c) => {
      const input = c.req.valid("json");
      // Plan checkout stays shut until the owner opens payments; top-up packs
      // (#412) stay open, but only where a payment grants their credits.
      const isTopUp = findTopUpPackById(input.variant.id) !== undefined;
      if (
        isTopUp ? !SELECTED_BILLING_CAPABILITIES.topUps : !PAID_CHECKOUT_ENABLED
      ) {
        throw new HttpException(HttpStatusCode.FORBIDDEN, {
          code: "billing:error.checkoutDisabled",
        });
      }
      // A plan is never charged at a total the page did not show (#1033).
      if (!isTopUp && input.shownTotal === undefined) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "billing:error.priceChanged",
        });
      }
      const result = await web.checkout({ user: c.var.user, ...input });
      await recordBillingAudit({
        referenceId: input.referenceId,
        actorId: c.var.user.id,
        ...extractRequestAuditMeta(c),
        action: "billing.checkout.created",
        resourceType: "billing_checkout",
        resourceId: input.variant.id,
        diff: { provider: web.provider, variantId: input.variant.id },
      });
      return c.json(result);
    },
  )
  .get(
    "/portal",
    validate("query", getBillingPortalSchema),
    enforceAuth,
    enforceVerifiedUser,
    enforceAccessToReference(["update", "delete"]),
    async (c) =>
      c.json(
        await web.getBillingPortal({
          user: c.var.user,
          ...c.req.valid("query"),
        }),
      ),
  )
  // Cancel flow (issue #585): the dialog's offers, then the exit survey.
  .get(
    "/cancel",
    validate("query", getCancelOptionsSchema),
    enforceAuth,
    enforceAccessToReference(["update", "delete"]),
    async (c) => {
      c.header("Cache-Control", "no-store");
      return c.json(await getCancelOptions(c.req.valid("query")));
    },
  )
  .post(
    "/cancel",
    validate("json", cancelSubscriptionSchema),
    enforceAuth,
    enforceVerifiedUser,
    enforceAccessToReference(["update", "delete"]),
    async (c) =>
      c.json(
        await cancelSubscription(
          c.req.valid("json"),
          c.var.user,
          extractRequestAuditMeta(c),
        ),
      ),
  )
  // RFC 8058 one-click target of the win-back email's List-Unsubscribe
  // (issue #585): mail clients post it without cookies or an Origin, so it
  // is CSRF-exempt and the signed token is the only authority. Same answer
  // for a good or bad token.
  .post("/email/unsubscribe", async (c) => {
    c.header("Cache-Control", "no-store");
    await unsubscribeBillingEmail(
      c.req.query("u")?.slice(0, 64) ?? "",
      c.req.query("t")?.slice(0, 128) ?? "",
    );
    return c.json({ ok: true }, 200);
  })
  // A client without one-click support opens the URL: show the page, whose
  // button posts (so link scanners unsubscribe no one).
  .get("/email/unsubscribe", (c) => {
    c.header("Cache-Control", "no-store");
    return c.redirect(
      billingEmailUnsubscribePath(
        c.req.query("locale"),
        c.req.query("u")?.slice(0, 64) ?? "",
        c.req.query("t")?.slice(0, 128) ?? "",
      ),
      303,
    );
  })
  .post(`/webhook/${web.provider}`, (c) =>
    web.webhookHandler(c.req.raw, { onPaymentEvent }),
  )
  // Local/e2e billing sandbox pay page; 404 unless BILLING_PROVIDER=sandbox.
  .route("/sandbox", billingSandboxRouter);
