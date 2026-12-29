import { isSubscriptionActive } from "@workspace/billing";
import {
  closeFoundingCheckouts,
  foundingSeatStatus,
  grantSeat,
  withdrawSeat,
} from "@workspace/billing-web/server";
import { getCustomersWithPurchasesByReferenceId } from "@workspace/billing/server";
import { eq } from "@workspace/db";
import { organization } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import {
  acquireWorkspaceAuditLock,
  recordAuditEvent,
  supportDiff,
} from "../audit/service";

import type { PrivacyActor } from "../privacy/service";
import type { GrantSeatResult } from "@workspace/billing-web/server";

/**
 * Founding-50 seats granted by Baynun staff (#1033). Callers check the admin
 * role. The workspace's audit chain is locked first (lock order: see
 * `audit/service.ts`), so two staff acting on one workspace take turns, and
 * the seat and its audit event commit together.
 */
interface FoundingSeatInput {
  workspaceId: string;
  actor: PrivacyActor;
}

const conflict = (code: string) =>
  new HttpException(HttpStatusCode.CONFLICT, { code });

const isPaying = async (workspaceId: string) =>
  (await getCustomersWithPurchasesByReferenceId(workspaceId)).some((customer) =>
    customer.subscriptions.some((row) => isSubscriptionActive(row)),
  );

const assertWorkspace = async (workspaceId: string) => {
  const [workspace] = await db
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  if (!workspace) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
    });
  }
};

export const getFoundingSeat = async (workspaceId: string) => {
  await assertWorkspace(workspaceId);
  const [status, isAlreadyPaying] = await Promise.all([
    db.transaction((tx) => foundingSeatStatus(tx, workspaceId, new Date())),
    isPaying(workspaceId),
  ]);
  return { ...status, isPaying: isAlreadyPaying };
};

const GRANT_REFUSALS: Partial<Record<GrantSeatResult, string>> = {
  used: "billing:error.foundingSeatUsed",
  closed: "billing:error.foundingClosed",
  store_has_seat: "billing:error.foundingStoreHasSeat",
  full: "billing:error.foundingFull",
};

export const grantFoundingSeat = async ({
  workspaceId,
  actor,
}: FoundingSeatInput) => {
  await assertWorkspace(workspaceId);
  // Checkout refuses a second plan beside a live one: a seat would be lost.
  if (await isPaying(workspaceId)) {
    throw conflict("billing:error.foundingAlreadyPaying");
  }
  await db.transaction(async (tx) => {
    await acquireWorkspaceAuditLock(tx, workspaceId);
    const result = await grantSeat(tx, workspaceId, new Date());
    const refusal = GRANT_REFUSALS[result];
    if (refusal) throw conflict(refusal);
    if (result !== "granted") return;
    await recordFoundingAudit(tx, "granted", { workspaceId, actor });
  });
  return getFoundingSeat(workspaceId);
};

export const withdrawFoundingSeat = async ({
  workspaceId,
  actor,
}: FoundingSeatInput) => {
  await assertWorkspace(workspaceId);
  await db.transaction(async (tx) => {
    await acquireWorkspaceAuditLock(tx, workspaceId);
    const result = await withdrawSeat(tx, workspaceId);
    if (result !== "withdrawn") {
      throw conflict(
        result === "used"
          ? "billing:error.foundingSeatUsed"
          : "billing:error.foundingNotGranted",
      );
    }
    // While the seat row is locked: a checkout opening now waits for it. If
    // one cannot be closed, the seat stays.
    try {
      await closeFoundingCheckouts(workspaceId);
    } catch (error) {
      // Paid meanwhile. Anything else, a timeout too: it may still be open.
      if (
        error instanceof HttpException &&
        error.status === HttpStatusCode.CONFLICT
      ) {
        throw error;
      }
      logger.error(
        `founding checkouts of ${workspaceId} not closed: ${String(error)}`,
      );
      throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
        code: "billing:error.foundingCheckoutOpen",
      });
    }
    await recordFoundingAudit(tx, "withdrawn", { workspaceId, actor });
  });
  return getFoundingSeat(workspaceId);
};

const recordFoundingAudit = (
  tx: Parameters<typeof acquireWorkspaceAuditLock>[0],
  change: "granted" | "withdrawn",
  { workspaceId, actor }: FoundingSeatInput,
) =>
  recordAuditEvent(
    {
      workspaceId,
      actorId: actor.userId,
      ipAddress: actor.ipAddress,
      userAgent: actor.userAgent,
      action: `billing.founding_seat.${change}`,
      resourceType: "founding_seat",
      resourceId: workspaceId,
      diff: supportDiff(),
    },
    tx,
  );
