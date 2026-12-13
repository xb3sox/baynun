/**
 * Workspace time zone (issue #213): the fallback zone for appointment
 * notices and dashboard times when an appointment has no valid stored zone.
 */
import * as z from "zod";

import { eq } from "@workspace/db";
import { organization } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { isValidTimeZone, resolveTimeZone } from "@workspace/shared/utils";

import {
  acquireWorkspaceAuditLock,
  recordAuditEvent,
} from "../../audit/service";

export const updateWorkspaceTimeZoneSchema = z.object({
  timeZone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine(isValidTimeZone, "Invalid IANA time zone"),
});

export async function getWorkspaceTimeZone(
  workspaceId: string,
): Promise<string> {
  const [row] = await db
    .select({ timeZone: organization.timeZone })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  return resolveTimeZone(row?.timeZone);
}

export async function updateWorkspaceTimeZone(input: {
  workspaceId: string;
  actorId: string;
  timeZone: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}): Promise<string> {
  const timeZone = resolveTimeZone(input.timeZone);
  return db.transaction(async (tx) => {
    // Audit chain, then the organization row: the audit lock order (#736).
    await acquireWorkspaceAuditLock(tx, input.workspaceId);
    const [previous] = await tx
      .select({ timeZone: organization.timeZone })
      .from(organization)
      .where(eq(organization.id, input.workspaceId))
      .for("no key update")
      .limit(1);
    if (previous?.timeZone === timeZone) return timeZone;
    await tx
      .update(organization)
      .set({ timeZone })
      .where(eq(organization.id, input.workspaceId));
    await recordAuditEvent(
      {
        workspaceId: input.workspaceId,
        actorType: "user",
        actorId: input.actorId,
        action: "workspace.time_zone_updated",
        resourceType: "organization",
        resourceId: input.workspaceId,
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
        diff: { from: previous?.timeZone ?? null, to: timeZone },
      },
      tx,
    );
    return timeZone;
  });
}
