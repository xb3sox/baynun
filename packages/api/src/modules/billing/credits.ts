import { findTopUpPackById } from "@workspace/billing";
import { and, eq, gt, isNull, lte, sql } from "@workspace/db";
import { messageCredit } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import type {
  BillingPaymentEvent,
  BillingTx,
} from "@workspace/billing-web/server";

/**
 * The end of the quota period `at` falls in: the next UTC month start. The
 * monthly AI quota counts per UTC calendar month (`countMonthlyAgentCredits`),
 * so purchased credits last until that period ends (no rollover).
 */
export const creditPeriodEnd = (at: Date) =>
  new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1));

/**
 * Credits a paid top-up pack (#412), inside the payment's transaction. Only
 * a confirmed payment that granted its purchase adds credits, and at most
 * once per provider payment: the ledger row is unique on it, so a
 * redelivered webhook or a reconciliation pass adds nothing.
 */
export const grantTopUpCredits = async (
  event: BillingPaymentEvent,
  tx: BillingTx,
) => {
  if (event.type !== "payment.confirmed" || event.periodEffect !== "granted") {
    return;
  }
  const pack = findTopUpPackById(event.variantId);
  if (!pack || !event.paymentId) return;
  // Credited when we confirm the payment (not the provider's paid time): a
  // payment made just before a month ends but confirmed after it must not
  // grant credits that are already expired.
  const grantedAt = new Date();
  const inserted = await tx
    .insert(messageCredit)
    .values({
      workspaceId: event.referenceId,
      credits: pack.credits,
      source: "top_up",
      variantId: pack.id,
      provider: event.provider,
      providerPaymentId: event.paymentId,
      attemptId: event.attemptId,
      grantedAt,
      expiresAt: creditPeriodEnd(grantedAt),
    })
    .onConflictDoNothing()
    .returning({ id: messageCredit.id });
  if (inserted.length) {
    logger.info(
      `[billing] ${pack.credits} credits granted to ${event.referenceId} (payment ${event.paymentId})`,
    );
  }
};

/**
 * A refund or void that ended the purchase also takes its credits back: the
 * grant is revoked (kept on record, no longer counted).
 */
export const revokeTopUpCredits = async (
  event: BillingPaymentEvent,
  tx: BillingTx,
) => {
  if (event.periodEffect !== "ended" || !event.paymentId) return;
  if (!findTopUpPackById(event.variantId)) return;
  await tx
    .update(messageCredit)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(messageCredit.workspaceId, event.referenceId),
        eq(messageCredit.provider, event.provider),
        eq(messageCredit.providerPaymentId, event.paymentId),
        isNull(messageCredit.revokedAt),
      ),
    );
};

/**
 * Purchased credits not yet spent this period (#413). The plan allowance is
 * spent first (see `checkWorkspaceChatQuota`); only usage above it draws on
 * the credits.
 */
export const creditsRemaining = ({
  used,
  planLimit,
  credits,
}: {
  used: number;
  planLimit: number;
  credits: number;
}) => Math.max(0, Math.min(credits, planLimit + credits - used));

/** Unexpired, unrevoked credits of one workspace at `now`. */
export async function countActiveCredits(
  workspaceId: string,
  now: Date = new Date(),
): Promise<number> {
  const [row] = await db
    .select({
      credits: sql<number>`COALESCE(SUM(${messageCredit.credits}), 0)::int`,
    })
    .from(messageCredit)
    .where(
      and(
        eq(messageCredit.workspaceId, workspaceId),
        lte(messageCredit.grantedAt, now),
        gt(messageCredit.expiresAt, now),
        isNull(messageCredit.revokedAt),
      ),
    );
  return row?.credits ?? 0;
}
