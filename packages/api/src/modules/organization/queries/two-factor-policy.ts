/**
 * Workspace "require 2FA for owners and admins" policy (issue #151). Off by
 * default; enforced by `enforceOrganizationTwoFactor` and the Better Auth
 * organization hooks.
 */
import * as z from "zod";

import { eq } from "@workspace/db";
import { organization, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import {
  acquireWorkspaceAuditLock,
  recordAuditEvent,
} from "../../audit/service";

export const updateTwoFactorPolicySchema = z.object({
  requireTwoFactor: z.boolean(),
});

export async function getTwoFactorPolicy(
  workspaceId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ requireTwoFactor: organization.requireTwoFactor })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  return row?.requireTwoFactor ?? false;
}

export async function updateTwoFactorPolicy(input: {
  workspaceId: string;
  actorId: string;
  requireTwoFactor: boolean;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    // Turning it on without 2FA yourself would lock you out at once.
    if (input.requireTwoFactor) {
      const [actor] = await tx
        .select({ twoFactorEnabled: user.twoFactorEnabled })
        .from(user)
        .where(eq(user.id, input.actorId))
        .limit(1);
      if (!actor?.twoFactorEnabled) {
        throw new HttpException(HttpStatusCode.FORBIDDEN, {
          code: "error.twoFactorRequired",
        });
      }
    }

    // Audit chain, then the organization row: the audit lock order (#736).
    await acquireWorkspaceAuditLock(tx, input.workspaceId);
    const [previous] = await tx
      .select({ requireTwoFactor: organization.requireTwoFactor })
      .from(organization)
      .where(eq(organization.id, input.workspaceId))
      .for("no key update")
      .limit(1);
    if (previous?.requireTwoFactor === input.requireTwoFactor) {
      return input.requireTwoFactor;
    }
    await tx
      .update(organization)
      .set({ requireTwoFactor: input.requireTwoFactor })
      .where(eq(organization.id, input.workspaceId));
    await recordAuditEvent(
      {
        workspaceId: input.workspaceId,
        actorType: "user",
        actorId: input.actorId,
        action: "workspace.two_factor_policy_updated",
        resourceType: "organization",
        resourceId: input.workspaceId,
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
        diff: {
          from: previous?.requireTwoFactor ?? false,
          to: input.requireTwoFactor,
        },
      },
      tx,
    );
    return input.requireTwoFactor;
  });
}
